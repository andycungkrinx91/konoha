#!/usr/bin/env node
/**
 * Behavior test: Per-install scrypt salt KDF for KONOHA_MASTER_KEY,
 * legacy fixed-salt fallback decryption (enc:v1 and enc:v2), lazy re-sealing on write,
 * POSIX 0600 salt file persistence across restarts, and tamper rejection.
 */
'use strict';

const test = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const crypto: typeof import('node:crypto') = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const LEGACY_SALT = 'konoha-vault-salt-v1';
const TEST_MASTER_KEY = 'konoha-kdf-regression-master-secret-2026';

function sealWithVaultKeyV1(vaultKey: Buffer, plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', vaultKey, iv);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `enc:v1:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${body.toString('hex')}`;
}

function sealWithVaultKeyV2(vaultKey: Buffer, plaintext: string): string {
  const salt = crypto.randomBytes(16);
  const derived = Buffer.from(crypto.hkdfSync('sha256', vaultKey, salt, 'konoha-vault-v2', 32));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derived, iv);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `enc:v2:${salt.toString('hex')}:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${body.toString('hex')}`;
}

function decryptDirectWithVaultKeyV2(vaultKey: Buffer, payload: string): string {
  const parts = payload.split(':');
  assert.equal(parts.length, 6, 'Expected enc:v2 envelope');
  assert.equal(parts[0], 'enc');
  assert.equal(parts[1], 'v2');
  const salt = Buffer.from(parts[2], 'hex');
  const iv = Buffer.from(parts[3], 'hex');
  const tag = Buffer.from(parts[4], 'hex');
  const body = Buffer.from(parts[5], 'hex');
  const derived = Buffer.from(crypto.hkdfSync('sha256', vaultKey, salt, 'konoha-vault-v2', 32));
  const decipher = crypto.createDecipheriv('aes-256-gcm', derived, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

function probeChildVaultKey(dbPath: string, masterKey: string): string {
  const kernelEntry = path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'index.js');
  const script = [
    `const k = require(${JSON.stringify(kernelEntry)});`,
    `const d = require(${JSON.stringify(path.join(REPO_ROOT, 'dist', 'src', 'db.js'))});`,
    'd.DB_PATH = process.env.KONOHA_DB_PATH;',
    'k.resetVaultKeyCache();',
    'process.stdout.write(JSON.stringify({',
    '  key: k.getVaultKey().toString("hex"),',
    '  saltPath: k.getSaltFilePath(),',
    '  cipher: k.encryptSecret("cross-install-check")',
    '}));'
  ].join('\n');
  return execFileSync(process.execPath, ['-e', script], {
    env: { ...process.env, KONOHA_DB_PATH: dbPath, KONOHA_MASTER_KEY: masterKey },
    encoding: 'utf8'
  });
}

test('Vault KDF uses per-install 0600 random salt, falls back to legacy fixed salt, lazy-migrates on write, and rejects tampering', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_vault_kdf_'));
  const installADir = path.join(tmpRoot, 'install-a');
  const installBDir = path.join(tmpRoot, 'install-b');
  fs.mkdirSync(installADir, { recursive: true });
  fs.mkdirSync(installBDir, { recursive: true });

  const dbPathA = path.join(installADir, 'konoha.db');
  const dbPathB = path.join(installBDir, 'konoha.db');

  const dbMod = require(path.join(REPO_ROOT, 'dist', 'src', 'db.js'));
  const kernel = require(path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'index.js'));
  const prevDbPath = dbMod.DB_PATH;
  const prevMaster = process.env.KONOHA_MASTER_KEY;

  try {
    // Two separate installs with the same KONOHA_MASTER_KEY derive distinct keys and ciphertexts.
    const resA1 = JSON.parse(probeChildVaultKey(dbPathA, TEST_MASTER_KEY));
    const resB1 = JSON.parse(probeChildVaultKey(dbPathB, TEST_MASTER_KEY));
    assert.notEqual(resA1.key, resB1.key, 'Separate installs must derive different vault keys');
    assert.notEqual(resA1.cipher, resB1.cipher, 'Separate installs must produce distinct ciphertexts');
    assert.equal(resA1.saltPath, path.join(installADir, '.vault_salt'));
    assert.equal(resB1.saltPath, path.join(installBDir, '.vault_salt'));
    assert.equal(fs.existsSync(resA1.saltPath), true);
    assert.equal(fs.existsSync(resB1.saltPath), true);
    assert.match(fs.readFileSync(resA1.saltPath, 'utf8').trim(), /^[0-9a-f]{64}$/);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(resA1.saltPath).mode & 0o777, 0o600, '.vault_salt must have POSIX mode 0600');
      assert.equal(fs.statSync(resB1.saltPath).mode & 0o777, 0o600, '.vault_salt must have POSIX mode 0600');
    }

    // Process restart (fresh subprocess and resetVaultKeyCache) reuses persisted salt and produces identical key.
    const resA2 = JSON.parse(probeChildVaultKey(dbPathA, TEST_MASTER_KEY));
    assert.equal(resA2.key, resA1.key, 'Second process load on same install must reuse persisted salt and key');

    // Configure in-process vault against Install A
    process.env.KONOHA_MASTER_KEY = TEST_MASTER_KEY;
    dbMod.DB_PATH = dbPathA;
    dbMod.setupSchema(dbMod.getConnection(dbPathA, false));
    kernel.resetVaultKeyCache();
    const installAKey = kernel.getVaultKey();
    assert.equal(installAKey.toString('hex'), resA1.key);

    // Ciphertext encrypted under Install B must fail in Install A.
    assert.throws(
      () => kernel.decryptSecret(resB1.cipher),
      /Crypto vault key unavailable or corrupted/i
    );

    // Legacy fixed-salt (konoha-vault-salt-v1) enc:v1 and enc:v2 ciphertexts both decrypt cleanly.
    const legacyFixedKey = crypto.scryptSync(TEST_MASTER_KEY, LEGACY_SALT, 32, { N: 16384, r: 8, p: 1 });
    assert.notEqual(installAKey.toString('hex'), legacyFixedKey.toString('hex'));

    const legacyV1Secret = 'legacy-v1-token-value';
    const legacyV2Secret = 'legacy-v2-token-value';
    const legacyV1Cipher = sealWithVaultKeyV1(legacyFixedKey, legacyV1Secret);
    const legacyV2Cipher = sealWithVaultKeyV2(legacyFixedKey, legacyV2Secret);

    assert.equal(kernel.decryptSecret(legacyV1Cipher), legacyV1Secret, 'Legacy fixed-salt enc:v1 must decrypt');
    assert.equal(kernel.decryptSecret(legacyV2Cipher), legacyV2Secret, 'Legacy fixed-salt enc:v2 must decrypt');

    // Lazy migration on write: re-sealing legacy fixed-salt enc:v1 and enc:v2 uses the per-install key.
    const migratedV1 = kernel.encryptSecret(legacyV1Cipher);
    const migratedV2 = kernel.encryptSecret(legacyV2Cipher);
    assert.ok(migratedV1.startsWith('enc:v2:'));
    assert.ok(migratedV2.startsWith('enc:v2:'));
    assert.notEqual(migratedV2, legacyV2Cipher, 'Legacy fixed-salt enc:v2 must be re-sealed under per-install key');
    assert.equal(decryptDirectWithVaultKeyV2(installAKey, migratedV1), legacyV1Secret);
    assert.equal(decryptDirectWithVaultKeyV2(installAKey, migratedV2), legacyV2Secret);
    assert.equal(kernel.encryptSecret(migratedV2), migratedV2, 'Already-migrated enc:v2 payload must remain idempotent');

    // Also verify lazy migration across SQLite write-on-update path (bridges).
    kernel.dbBridges.upsertBridge(
      { name: 'legacy-salt-bridge', port: 11439, provider: 'openai', enabled: true, apiKey: legacyV2Cipher },
      dbPathA
    );
    const bridgeConn = dbMod.getConnection(dbPathA, false);
    const storedBridgeRow = bridgeConn.prepare('SELECT api_key FROM bridges WHERE name = ?').get('legacy-salt-bridge') as { api_key: string };
    bridgeConn.close();
    assert.equal(decryptDirectWithVaultKeyV2(installAKey, storedBridgeRow.api_key), legacyV2Secret);

    // Tampered ciphertexts (v1 and v2) must throw instead of returning null or plaintext.
    const v1Parts = legacyV1Cipher.split(':');
    v1Parts[4] = (v1Parts[4].startsWith('aa') ? 'bb' : 'aa') + v1Parts[4].slice(2);
    assert.throws(() => kernel.decryptSecret(v1Parts.join(':')), /Crypto vault key unavailable or corrupted/i);

    const v2Parts = legacyV2Cipher.split(':');
    v2Parts[5] = (v2Parts[5].startsWith('aa') ? 'bb' : 'aa') + v2Parts[5].slice(2);
    assert.throws(() => kernel.decryptSecret(v2Parts.join(':')), /Crypto vault key unavailable or corrupted/i);

    // Corrupted .vault_salt file must throw cleanly instead of regenerating silently.
    fs.writeFileSync(resB1.saltPath, 'not-valid-hex-salt\n', 'utf8');
    dbMod.DB_PATH = dbPathB;
    kernel.resetVaultKeyCache();
    assert.throws(() => kernel.getVaultKey(), /Crypto vault salt unavailable or corrupted/i);
  } finally {
    dbMod.DB_PATH = prevDbPath;
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    kernel.resetVaultKeyCache();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
