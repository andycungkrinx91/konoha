/**
 * Test Suite: Post-Quantum Cryptographic Readiness (Issue #90)
 *
 * Verifies:
 * - Node.js >=24.0.0 runtime compatibility and OpenSSL TLS 1.3 hybrid PQ probing
 * - Real local TLS 1.3 hybrid PQ negotiation (X25519MLKEM768) and classical fallback classification
 * - Non-breaking TLS 1.2 classical server compatibility and HTTP/2 hybrid PQ negotiation
 * - Session token upgrade from 128-bit (32 hex) to 256-bit (64 hex) with persisted 128-bit compatibility
 * - Vault v3 (enc:v3:) AES-256-GCM + HKDF-SHA256 + AAD deterministic compatibility and tamper rejection
 */

'use strict';

const assert: typeof import('node:assert') = require('node:assert');
const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const http2 = require('node:http2') as typeof import('node:http2');
const https = require('node:https') as typeof import('node:https');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
import type * as http from 'node:http';
import type { SecureServerOptions as Http2SecureServerOptions } from 'node:http2';
import type { RequestOptions as HttpsRequestOptions, ServerOptions as HttpsServerOptions } from 'node:https';
import type * as tls from 'node:tls';

interface TlsSocketKeyExchangeInspection {
  protocol: string | null;
  cipher: string | null;
  classification: 'hybrid_pq' | 'classical_fallback' | 'unknown';
  isPostQuantumProtected: boolean;
  group: string | null;
  keyType: string | null;
}

interface ApiAuthTokenContext {
  sessionToken?: string | null;
  previousSessionToken?: string | null;
  previousTokenExpiresAt?: number | null;
}

interface ApiAuthModule {
  isValidSessionToken(token: string, ctx: ApiAuthTokenContext): boolean;
  isValidCsrfToken(token: string, ctx: ApiAuthTokenContext): boolean;
  deriveCsrfToken(sessionToken: string): string;
}

interface CommonAuthModule {
  isAuthorizedRequest(req: http.IncomingMessage, sessionToken: string): boolean;
}

const kernel = require('@konoha/kernel');
const adapters = require('@konoha/adapters');
const apiAuth = require('../packages/adapters/dist/http/web/api_auth.js') as ApiAuthModule;
const common = require('../packages/adapters/dist/http/web/controllers/common.js') as CommonAuthModule;

// Child-process mode for isolated HOME token persistence tests (never touches host ~/.konoha).
if (process.argv.includes('--child-token-compat')) {
  runIsolatedTokenPersistenceChecks();
  process.exit(0);
}

function derLen(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer | Buffer[]): Buffer {
  const buf = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLen(buf.length), buf]);
}

function derSeq(items: Buffer[]): Buffer {
  return derTag(0x30, items);
}

function derSet(items: Buffer[]): Buffer {
  return derTag(0x31, items);
}

function derInt(bufOrNum: Buffer | number): Buffer {
  let b = typeof bufOrNum === 'number' ? Buffer.from([bufOrNum]) : Buffer.from(bufOrNum);
  while (b.length > 1 && b[0] === 0 && (b[1] & 0x80) === 0) {
    b = b.subarray(1);
  }
  if (b[0] & 0x80) {
    b = Buffer.concat([Buffer.from([0x00]), b]);
  }
  return derTag(0x02, b);
}

function derBitString(buf: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derOctetString(buf: Buffer): Buffer {
  return derTag(0x04, buf);
}

function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number);
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let v = parts[i];
    const tmp = [v & 0x7f];
    v >>= 7;
    while (v > 0) {
      tmp.unshift((v & 0x7f) | 0x80);
      v >>= 7;
    }
    out.push(...tmp);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtf8(value: string): Buffer {
  return derTag(0x0c, Buffer.from(value, 'utf8'));
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const y = String(date.getUTCFullYear()).slice(-2);
  const s = `${y}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  return derTag(0x17, Buffer.from(s, 'ascii'));
}

function derExplicit(tagNum: number, content: Buffer): Buffer {
  return derTag(0xa0 | tagNum, content);
}

/** Generate an ephemeral in-memory self-signed EC P-256 X.509 v3 certificate for localhost/127.0.0.1. */
function generateEphemeralSelfSignedCert(): { key: string; cert: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

  const sigAlg = derSeq([derOid('1.2.840.10045.4.3.2')]);
  const cn = derSeq([derSet([derSeq([derOid('2.5.4.3'), derUtf8('localhost')])])]);
  const now = new Date(Date.now() - 60_000);
  const later = new Date(Date.now() + 86_400_000);
  const validity = derSeq([derUtcTime(now), derUtcTime(later)]);
  const serial = derInt(crypto.randomBytes(8));

  const sanValue = derSeq([
    derTag(0x82, Buffer.from('localhost', 'ascii')),
    derTag(0x87, Buffer.from([127, 0, 0, 1]))
  ]);
  const sanExt = derSeq([derOid('2.5.29.17'), derOctetString(sanValue)]);
  const basicConstraintsExt = derSeq([derOid('2.5.29.19'), derOctetString(derSeq([]))]);
  const extensions = derExplicit(3, derSeq([basicConstraintsExt, sanExt]));

  const tbs = derSeq([
    derExplicit(0, derInt(2)),
    serial,
    sigAlg,
    cn,
    validity,
    cn,
    spkiDer,
    extensions
  ]);

  const sig = crypto.sign('sha256', tbs, privateKey);
  const certDer = derSeq([tbs, sigAlg, derBitString(sig)]);
  const b64Lines = certDer.toString('base64').match(/.{1,64}/g) || [];
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64Lines.join('\n')}\n-----END CERTIFICATE-----\n`;
  return { key: keyPem, cert: certPem };
}

function runIsolatedTokenPersistenceChecks(): void {
  const legacyToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  assert.strictEqual(legacyToken.length, 32, 'Legacy token fixture must be 32 hex chars (128-bit)');

  const tokenFile = kernel.getTokenFilePath();
  fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
  fs.writeFileSync(tokenFile, `${legacyToken}\n`, { encoding: 'utf8', mode: 0o600 });

  assert.strictEqual(kernel.readSessionToken(), legacyToken, 'readSessionToken must accept persisted 128-bit token');
  const legacyAge = kernel.readPersistedTokenAgeMs();
  assert.ok(legacyAge !== null, 'readPersistedTokenAgeMs must accept persisted 128-bit token');
  assert.strictEqual(legacyAge.token, legacyToken);
  assert.ok(legacyAge.ageMs >= 0);

  const freshToken = kernel.generateSessionToken();
  assert.strictEqual(freshToken.length, 64, 'Fresh session token must be 64 hex chars (256-bit)');
  assert.strictEqual(kernel.persistSessionToken(freshToken), true, 'persistSessionToken must persist fresh 256-bit token');
  assert.strictEqual(kernel.readSessionToken(), freshToken);
  const freshAge = kernel.readPersistedTokenAgeMs();
  assert.ok(freshAge !== null && freshAge.token === freshToken);

  fs.writeFileSync(tokenFile, 'short-token', { encoding: 'utf8', mode: 0o600 });
  assert.strictEqual(kernel.readPersistedTokenAgeMs(), null, 'Tokens shorter than 16 chars must be rejected');
}

async function runHttpsHandshake(
  certBundle: { key: string; cert: string },
  serverOptions: HttpsServerOptions,
  clientOptions: HttpsRequestOptions = {}
): Promise<{ status: number; inspection: TlsSocketKeyExchangeInspection }> {
  const server = https.createServer(
    {
      key: certBundle.key,
      cert: certBundle.cert,
      ...serverOptions
    },
    (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    }
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object', 'TLS server must bind an ephemeral port');

  try {
    return await new Promise((resolve, reject) => {
      const reqOpts = kernel.buildPostQuantumTlsClientOptions({
        hostname: '127.0.0.1',
        port: addr.port,
        path: '/',
        method: 'GET',
        servername: 'localhost',
        ca: certBundle.cert,
        agent: false,
        ...clientOptions
      });
      const req = https.request(reqOpts, (res) => {
        const tlsSocket = res.socket as tls.TLSSocket;
        const inspection = kernel.inspectTlsSocketKeyExchange(tlsSocket);
        res.resume();
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, inspection });
        });
      });
      req.on('error', reject);
      req.end();
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function runHttp2Handshake(
  certBundle: { key: string; cert: string },
  serverOptions: Http2SecureServerOptions
): Promise<TlsSocketKeyExchangeInspection> {
  const server = http2.createSecureServer({
    key: certBundle.key,
    cert: certBundle.cert,
    ...serverOptions
  });
  server.on('stream', (stream) => {
    stream.respond({ ':status': 200 });
    stream.end('h2-ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object', 'HTTP/2 server must bind an ephemeral port');

  const client = http2.connect(
    `https://localhost:${addr.port}`,
    kernel.buildPostQuantumTlsClientOptions({
      ca: certBundle.cert,
      rejectUnauthorized: true
    })
  );
  try {
    return await new Promise((resolve, reject) => {
      client.on('error', reject);
      client.on('connect', (_session, socket) => {
        resolve(kernel.inspectTlsSocketKeyExchange(socket as tls.TLSSocket));
      });
    });
  } finally {
    client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function testClassifierUnitCases(): void {
  const hybridCases = [
    { type: 'TLSGroup', name: 'X25519MLKEM768' },
    { type: 'TLSGroup', name: 'SecP256r1MLKEM768' },
    { type: 'TLSGroup', name: 'SecP384r1MLKEM1024' },
    { type: 'TLSGroup', name: 'MLKEM768' }
  ];
  for (const sample of hybridCases) {
    const res = kernel.classifyTlsKeyExchange(sample);
    assert.strictEqual(res.classification, 'hybrid_pq', `${sample.name} must classify as hybrid_pq`);
    assert.strictEqual(res.isPostQuantumProtected, true, `${sample.name} must set isPostQuantumProtected=true`);
    assert.strictEqual(res.group, sample.name);
  }

  const classicalCases = [
    { type: 'ECDH', name: 'X25519', size: 253 },
    { type: 'ECDH', name: 'prime256v1', size: 256 },
    { type: 'ECDH', name: 'P-256', size: 256 },
    { type: 'ECDH', name: 'secp384r1', size: 384 },
    { type: 'ECDH', name: 'X448', size: 448 },
    { type: 'DH', size: 2048 }
  ];
  for (const sample of classicalCases) {
    const res = kernel.classifyTlsKeyExchange(sample);
    assert.strictEqual(res.classification, 'classical_fallback', `${sample.name || sample.type} must classify as classical_fallback`);
    assert.strictEqual(res.isPostQuantumProtected, false, 'Classical fallback must NEVER be reported as PQ-protected');
  }

  for (const unknownSample of [null, undefined, {}, { type: 'TLSGroup', name: 'CUSTOM_OPAQUE' }]) {
    const res = kernel.classifyTlsKeyExchange(unknownSample);
    assert.strictEqual(res.classification, 'unknown');
    assert.strictEqual(res.isPostQuantumProtected, false);
  }

  const downgraded = kernel.inspectTlsSocketKeyExchange({
    getProtocol: () => 'TLSv1.2',
    getEphemeralKeyInfo: () => ({ type: 'TLSGroup', name: 'X25519MLKEM768' })
  });
  assert.strictEqual(downgraded.isPostQuantumProtected, false, 'Non-TLS 1.3 sockets must never be reported as hybrid PQ');
  assert.strictEqual(downgraded.classification, 'unknown');
}

function testSessionTokenUpgradeAndCompat(): void {
  assert.strictEqual(kernel.SESSION_TOKEN_BYTES, 32, 'Session tokens must use 32 random bytes (256-bit)');

  const generated = new Set<string>();
  for (let i = 0; i < 64; i += 1) {
    const tok = kernel.generateSessionToken();
    assert.match(tok, /^[0-9a-f]{64}$/, 'Generated session token must be 64 lowercase hex characters');
    generated.add(tok);
  }
  assert.strictEqual(generated.size, 64, 'All generated 256-bit session tokens must be unique');

  const adapterTok = adapters.loadHttpAdapter().generateSessionToken();
  assert.match(adapterTok, /^[0-9a-f]{64}$/, 'HTTP adapter generateSessionToken must emit 64 lowercase hex chars');

  const legacy128 = '0123456789abcdef0123456789abcdef';
  const fresh256 = kernel.generateSessionToken();

  assert.strictEqual(apiAuth.isValidSessionToken(legacy128, { sessionToken: legacy128 }), true);
  assert.strictEqual(apiAuth.isValidSessionToken(fresh256, { sessionToken: fresh256 }), true);
  assert.strictEqual(apiAuth.isValidSessionToken(legacy128, { sessionToken: fresh256 }), false);
  assert.strictEqual(apiAuth.isValidSessionToken(fresh256, { sessionToken: legacy128 }), false);

  const graceCtx = {
    sessionToken: fresh256,
    previousSessionToken: legacy128,
    previousTokenExpiresAt: Date.now() + 60_000
  };
  assert.strictEqual(apiAuth.isValidSessionToken(fresh256, graceCtx), true, 'New 256-bit token must validate during grace window');
  assert.strictEqual(apiAuth.isValidSessionToken(legacy128, graceCtx), true, 'Persisted 128-bit token must remain valid during grace window');
  assert.strictEqual(apiAuth.isValidCsrfToken(apiAuth.deriveCsrfToken(fresh256), graceCtx), true);
  assert.strictEqual(apiAuth.isValidCsrfToken(apiAuth.deriveCsrfToken(legacy128), graceCtx), true);

  const expiredGraceCtx = {
    sessionToken: fresh256,
    previousSessionToken: legacy128,
    previousTokenExpiresAt: Date.now() - 1_000
  };
  assert.strictEqual(apiAuth.isValidSessionToken(legacy128, expiredGraceCtx), false);

  const makeMockReq = (token: string): http.IncomingMessage =>
    ({ headers: { 'x-konoha-web-token': token }, url: '/api/v1/health' }) as unknown as http.IncomingMessage;
  assert.strictEqual(common.isAuthorizedRequest(makeMockReq(legacy128), legacy128), true);
  assert.strictEqual(common.isAuthorizedRequest(makeMockReq(fresh256), fresh256), true);
  assert.strictEqual(common.isAuthorizedRequest(makeMockReq(legacy128), fresh256), false);

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-pq-token-'));
  try {
    const child = spawnSync(process.execPath, [__filename, '--child-token-compat'], {
      env: { ...process.env, HOME: tmpHome, USERPROFILE: tmpHome },
      encoding: 'utf8',
      timeout: 15_000
    });
    assert.strictEqual(
      child.status,
      0,
      `Isolated token persistence check failed: ${child.stderr || child.stdout}`
    );
  } finally {
    rmSyncWithRetry(tmpHome, { recursive: true, force: true });
  }
}

function testVaultV3PostQuantumCompatibility(): void {
  const fixedKey = Buffer.from(
    '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f',
    'hex'
  );
  const fixedSalt = Buffer.from('101112131415161718191a1b1c1d1e1f', 'hex');
  const fixedIv = Buffer.from('202122232425262728292a2b', 'hex');
  const aad = kernel.buildVaultCredentialAad('pq-compat-secret', 'token', 1);
  const plaintext = JSON.stringify({ token: 'ghp_post_quantum_vault_v3_regression_vector' });

  // Independently construct an enc:v3: ciphertext using the published HKDF-SHA256 + AES-256-GCM spec
  // to prove stored-data compatibility across upgrades.
  const derivedSubkey = Buffer.from(crypto.hkdfSync('sha256', fixedKey, fixedSalt, 'konoha-vault-v3', 32));
  const cipher = crypto.createCipheriv('aes-256-gcm', derivedSubkey, fixedIv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const knownEnvelope = `enc:v3:${fixedSalt.toString('hex')}:${fixedIv.toString('hex')}:${tag.toString('hex')}:${ct.toString('hex')}`;

  assert.strictEqual(
    kernel.decryptSecretWithAad(knownEnvelope, aad, { key: fixedKey }),
    plaintext,
    'Stored enc:v3: deterministic compatibility vector must decrypt identically'
  );

  const enc1 = kernel.encryptSecretWithAad(plaintext, aad, { key: fixedKey });
  const enc2 = kernel.encryptSecretWithAad(plaintext, aad, { key: fixedKey });
  assert.ok(enc1.startsWith('enc:v3:'));
  assert.notStrictEqual(enc1, enc2, 'Each enc:v3: encryption must use fresh random salt and IV');
  const parts = enc1.split(':');
  assert.strictEqual(parts.length, 6);
  assert.strictEqual(parts[2].length, 32, 'v3 salt must be 16 bytes (32 hex)');
  assert.strictEqual(parts[3].length, 24, 'v3 IV must be 12 bytes (24 hex)');
  assert.strictEqual(parts[4].length, 32, 'v3 GCM auth tag must be 16 bytes (32 hex)');
  assert.strictEqual(kernel.decryptSecretWithAad(enc1, aad, { key: fixedKey }), plaintext);

  const wrongNameAad = kernel.buildVaultCredentialAad('other-secret', 'token', 1);
  const wrongKindAad = kernel.buildVaultCredentialAad('pq-compat-secret', 'api_key', 1);
  const wrongVerAad = kernel.buildVaultCredentialAad('pq-compat-secret', 'token', 2);
  for (const badAad of [wrongNameAad, wrongKindAad, wrongVerAad]) {
    assert.throws(
      () => kernel.decryptSecretWithAad(knownEnvelope, badAad, { key: fixedKey }),
      /Crypto vault v3 decryption failed/i,
      'AAD mismatch must fail closed'
    );
  }

  const tamperedParts = knownEnvelope.split(':');
  const firstTagByte = parseInt(tamperedParts[4].slice(0, 2), 16);
  tamperedParts[4] = (firstTagByte ^ 0xff).toString(16).padStart(2, '0') + tamperedParts[4].slice(2);
  assert.throws(
    () => kernel.decryptSecretWithAad(tamperedParts.join(':'), aad, { key: fixedKey }),
    /Crypto vault v3 decryption failed/i,
    'Tampered GCM tag must fail closed'
  );

  assert.throws(
    () => kernel.encryptSecretWithAad(plaintext, aad, { key: Buffer.alloc(16) }),
    /must be a 32-byte Buffer/i,
    'Vault v3 must enforce 256-bit (32-byte) master keys'
  );
}

async function runTests(): Promise<void> {
  console.log('Running test_post_quantum_readiness.ts...');

  const majorNode = Number.parseInt(process.versions.node.split('.')[0] || '0', 10);
  assert.ok(majorNode >= 24, `Konoha requires Node.js >=24.0.0, found ${process.version}`);

  kernel.resetTlsPqCapabilityCache();
  const caps = kernel.probeRuntimeTlsPqCapabilities();
  assert.strictEqual(caps.nodeVersion, process.version);
  assert.ok(caps.opensslVersion && caps.opensslVersion.length > 0, 'OpenSSL version must be reported');
  assert.strictEqual(kernel.isTlsGroupSupported('X25519'), true, 'Classical X25519 must be supported');
  assert.strictEqual(kernel.isTlsGroupSupported('NONEXISTENT_PQ_GROUP_XYZ'), false, 'Invalid group must return false');

  const mergedDefault = kernel.buildPostQuantumTlsClientOptions({ hostname: 'example.com' });
  assert.strictEqual(mergedDefault.ecdhCurve, caps.preferredEcdhCurve);
  const mergedCustom = kernel.buildPostQuantumTlsClientOptions({ ecdhCurve: 'X25519' });
  assert.strictEqual(mergedCustom.ecdhCurve, 'X25519', 'Explicit caller ecdhCurve must be preserved');

  testClassifierUnitCases();

  const certBundle = generateEphemeralSelfSignedCert();

  if (caps.hybridPqSupported && caps.supportedHybridGroups.includes('X25519MLKEM768')) {
    const hybridRes = await runHttpsHandshake(certBundle, {
      minVersion: 'TLSv1.3',
      ecdhCurve: 'X25519MLKEM768:X25519'
    });
    assert.strictEqual(hybridRes.status, 200);
    assert.strictEqual(hybridRes.inspection.protocol, 'TLSv1.3');
    assert.strictEqual(hybridRes.inspection.group, 'X25519MLKEM768');
    assert.strictEqual(hybridRes.inspection.classification, 'hybrid_pq');
    assert.strictEqual(hybridRes.inspection.isPostQuantumProtected, true);
    console.log(
      `  ok   TLS 1.3 hybrid PQ verified (${caps.nodeVersion}, OpenSSL ${caps.opensslVersion}, group=${hybridRes.inspection.group})`
    );

    const h2Inspection = await runHttp2Handshake(certBundle, {
      minVersion: 'TLSv1.2',
      ecdhCurve: 'X25519MLKEM768:X25519'
    });
    assert.strictEqual(h2Inspection.protocol, 'TLSv1.3');
    assert.strictEqual(h2Inspection.group, 'X25519MLKEM768');
    assert.strictEqual(h2Inspection.classification, 'hybrid_pq');
    assert.strictEqual(h2Inspection.isPostQuantumProtected, true);
    console.log(`  ok   HTTP/2 TLS 1.3 hybrid PQ verified (group=${h2Inspection.group})`);
  } else {
    console.log(
      `  note Runtime (${caps.nodeVersion}, OpenSSL ${caps.opensslVersion}) does not advertise X25519MLKEM768; preferredEcdhCurve=${caps.preferredEcdhCurve}`
    );
  }

  const classicalX25519 = await runHttpsHandshake(certBundle, {
    minVersion: 'TLSv1.3',
    ecdhCurve: 'X25519'
  });
  assert.strictEqual(classicalX25519.status, 200);
  assert.strictEqual(classicalX25519.inspection.protocol, 'TLSv1.3');
  assert.strictEqual(classicalX25519.inspection.group, 'X25519');
  assert.strictEqual(classicalX25519.inspection.classification, 'classical_fallback');
  assert.strictEqual(classicalX25519.inspection.isPostQuantumProtected, false);
  console.log('  ok   TLS 1.3 classical X25519 fallback negotiated cleanly and NOT reported as PQ');

  const classicalP256 = await runHttpsHandshake(certBundle, {
    minVersion: 'TLSv1.3',
    ecdhCurve: 'prime256v1'
  });
  assert.strictEqual(classicalP256.status, 200);
  assert.strictEqual(classicalP256.inspection.protocol, 'TLSv1.3');
  assert.strictEqual(classicalP256.inspection.group, 'prime256v1');
  assert.strictEqual(classicalP256.inspection.classification, 'classical_fallback');
  assert.strictEqual(classicalP256.inspection.isPostQuantumProtected, false);
  console.log('  ok   TLS 1.3 classical prime256v1 fallback negotiated cleanly and NOT reported as PQ');

  const classicalTls12 = await runHttpsHandshake(certBundle, {
    minVersion: 'TLSv1.2',
    maxVersion: 'TLSv1.2',
    ecdhCurve: 'prime256v1'
  });
  assert.strictEqual(classicalTls12.status, 200);
  assert.strictEqual(classicalTls12.inspection.protocol, 'TLSv1.2');
  assert.strictEqual(classicalTls12.inspection.classification, 'classical_fallback');
  assert.strictEqual(classicalTls12.inspection.isPostQuantumProtected, false);
  console.log('  ok   TLS 1.2 classical server compatibility verified (non-breaking fallback)');

  testSessionTokenUpgradeAndCompat();
  console.log('  ok   Session tokens upgraded to 256-bit (64 hex) with 128-bit persistence compatibility');

  testVaultV3PostQuantumCompatibility();
  console.log('  ok   Vault v3 (enc:v3:) AES-256-GCM + HKDF-SHA256 + AAD compatibility verified');

  console.log('✓ All Post-Quantum Cryptographic Readiness tests passed cleanly.');
}

runTests().catch((err) => {
  console.error('Post-quantum readiness test failed:', err);
  process.exit(1);
});
