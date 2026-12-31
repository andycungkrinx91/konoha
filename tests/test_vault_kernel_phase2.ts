#!/usr/bin/env node
/**
 * Phase 2 Comprehensive Automated Tests:
 * - All 7 credential kinds CRUD + zero-leakage metadata invariants
 * - SQLite row-swap, rename, kind-coercion, and key_version tamper rejection (AAD)
 * - Missing-key fail-closed detector for enc:v3: in vault_credentials (.vault_key & .vault_salt)
 * - 3-tier master key provider (passphrase + TTL auto-lock, mock os_keychain, sidecar)
 * - Secret rotation, atomic rekey, and full transactional rollback on corrupt row
 * - Policies, cascade delete, audit redaction, schema v11 -> v12 upgrade, backup/restore round-trip
 */

'use strict';

const test = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const crypto: typeof import('node:crypto') = require('node:crypto');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const REPO_ROOT = path.resolve(__dirname, '..');
const kernel = require(path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'index.js'));
const dbMod = require(path.join(REPO_ROOT, 'dist', 'src', 'db.js'));

function createIsolatedDb(prefix: string): { tmpDir: string; dbPath: string; conn: ReturnType<typeof dbMod.getConnection> } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dbPath = path.join(tmpDir, 'konoha.db');
  const conn = dbMod.getConnection(dbPath, false);
  dbMod.setupSchema(conn);
  return { tmpDir, dbPath, conn };
}

function buildSevenKindFixtures(): Array<{
  name: string;
  kind: string;
  payload: Record<string, unknown>;
  secrets: string[];
  allowedHosts: string[];
  allowedTools: string[];
}> {
  return [
    {
      name: 'prod-aws',
      kind: 'ak_sk',
      payload: {
        accessKeyId: 'AKIAEXAMPLE000000001',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY1',
        sessionToken: 'FwoGZXIvYXdzEBYaDTestSessionTokenValue',
        region: 'ap-southeast-1',
        endpointUrl: 'https://s3.ap-southeast-1.amazonaws.com'
      },
      secrets: [
        'AKIAEXAMPLE000000001',
        'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY1',
        'FwoGZXIvYXdzEBYaDTestSessionTokenValue'
      ],
      allowedHosts: ['*.amazonaws.com'],
      allowedTools: ['aws', 's3', 'terraform']
    },
    {
      name: 'bastion-ssh',
      kind: 'ssh_key',
      payload: {
        privateKeyPem: '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU=\n-----END OPENSSH PRIVATE KEY-----',
        passphrase: 'ssh-key-passphrase-secret',
        username: 'deploy',
        defaultPort: 2222
      },
      secrets: ['b3BlbnNzaC1rZXktdjEAAAAABG5vbmU=', 'ssh-key-passphrase-secret'],
      allowedHosts: ['bastion.internal.example', '*.prod.example'],
      allowedTools: ['ssh', 'scp', 'rsync']
    },
    {
      name: 'gh-release-token',
      kind: 'token',
      payload: { token: 'ghp_VaultPhase2TokenSecretValue999999', tokenType: 'pat', scopes: ['repo'] },
      secrets: ['ghp_VaultPhase2TokenSecretValue999999'],
      allowedHosts: ['api.github.com'],
      allowedTools: ['gh', 'http']
    },
    {
      name: 'stripe-api-key',
      kind: 'api_key',
      payload: {
        apiKey: 'sk-vault-phase2-api-key-secret-value-001',
        headerName: 'Authorization',
        prefix: 'Bearer',
        baseUrl: 'https://api.example.test'
      },
      secrets: ['sk-vault-phase2-api-key-secret-value-001'],
      allowedHosts: ['api.example.test'],
      allowedTools: ['http', 'curl']
    },
    {
      name: 'pg-readonly',
      kind: 'username_password',
      payload: {
        username: 'readonly_user',
        password: 'PgSuperSecretPassword!2026',
        domain: 'analytics',
        service: 'postgres'
      },
      secrets: ['PgSuperSecretPassword!2026'],
      allowedHosts: ['db.internal.example'],
      allowedTools: ['psql']
    },
    {
      name: 'eks-staging',
      kind: 'kubeconfig',
      payload: {
        kubeconfigYaml: 'apiVersion: v1\nkind: Config\nusers:\n- name: stg\n  user:\n    token: kube-secret-bearer-token-888\n',
        defaultContext: 'staging-ctx',
        defaultNamespace: 'payments'
      },
      secrets: ['kube-secret-bearer-token-888'],
      allowedHosts: ['k8s.staging.example'],
      allowedTools: ['kubectl', 'helm']
    },
    {
      name: 'webhook-hmac',
      kind: 'secret',
      payload: { value: 'whsec_phase2_generic_secret_material', envVarName: 'WEBHOOK_SIGNING_KEY', notes: 'internal' },
      secrets: ['whsec_phase2_generic_secret_material'],
      allowedHosts: ['*'],
      allowedTools: ['custom']
    }
  ];
}

test('All 7 credential kinds CRUD enforce enc:v3: storage and zero secret leakage in metadata APIs', () => {
  const { tmpDir, dbPath, conn } = createIsolatedDb('konoha-vault-crud-');
  const masterKey = crypto.randomBytes(32);
  try {
    const fixtures = buildSevenKindFixtures();
    for (const fx of fixtures) {
      const created = kernel.createVaultCredential(
        conn,
        {
          name: fx.name,
          kind: fx.kind,
          payload: fx.payload,
          description: `Fixture for ${fx.kind}`,
          approvalMode: 'policy',
          allowedHosts: fx.allowedHosts,
          allowedTools: fx.allowedTools
        },
        { key: masterKey, dbPath }
      );
      assert.equal(created.name, fx.name);
      assert.equal(created.kind, fx.kind);
      assert.equal(created.keyVersion, 1);
      assert.equal('payload_enc' in created, false);

      const meta = kernel.getVaultCredentialMeta(conn, fx.name);
      assert.ok(meta, `getVaultCredentialMeta must return ${fx.name}`);
      const metaJson = JSON.stringify(meta);
      for (const secret of fx.secrets) {
        assert.equal(metaJson.includes(secret), false, `Metadata for ${fx.name} must not leak secret`);
      }

      const rawRow = conn.prepare('SELECT payload_enc FROM vault_credentials WHERE name = ?').get(fx.name) as { payload_enc: string };
      assert.ok(rawRow.payload_enc.startsWith('enc:v3:'), `${fx.name} must be stored as enc:v3:`);
      for (const secret of fx.secrets) {
        assert.equal(rawRow.payload_enc.includes(secret), false, 'Encrypted DB column must never contain plaintext');
      }

      const decrypted = kernel.decryptVaultCredentialPayload(conn, fx.name, { key: masterKey, touchLastUsed: true });
      assert.deepEqual(decrypted.payload, fx.payload);
      assert.ok(decrypted.meta.lastUsedAt, 'touchLastUsed must persist lastUsedAt');
    }

    const allMeta = kernel.listVaultCredentialsMeta(conn);
    assert.equal(allMeta.length, 7);
    const allMetaJson = JSON.stringify(allMeta);
    for (const fx of fixtures) {
      for (const secret of fx.secrets) {
        assert.equal(allMetaJson.includes(secret), false, 'listVaultCredentialsMeta must leak zero secrets');
      }
    }

    const sshOnly = kernel.listVaultCredentialsMeta(conn, { kind: 'ssh_key' });
    assert.equal(sshOnly.length, 1);
    assert.equal(sshOnly[0].name, 'bastion-ssh');

    const hostFiltered = kernel.listVaultCredentialsMeta(conn, { host: 'app.prod.example' });
    assert.ok(hostFiltered.some((m: { name: string }) => m.name === 'bastion-ssh'));
    assert.ok(hostFiltered.some((m: { name: string }) => m.name === 'webhook-hmac'));
    assert.equal(hostFiltered.some((m: { name: string }) => m.name === 'pg-readonly'), false);
  } finally {
    conn.close();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('SQLite row-swap, rename, kind-alter, and key_version tamper all fail closed via AAD verification', () => {
  const { tmpDir, conn } = createIsolatedDb('konoha-vault-tamper-');
  const key = crypto.randomBytes(32);
  try {
    kernel.createVaultCredential(conn, { name: 'cred-alpha', kind: 'token', payload: { token: 'alpha-secret-token' } }, { key });
    kernel.createVaultCredential(conn, { name: 'cred-beta', kind: 'token', payload: { token: 'beta-secret-token' } }, { key });

    // Attack 1: Swap payload_enc between cred-alpha and cred-beta.
    const rowAlpha = conn.prepare('SELECT payload_enc FROM vault_credentials WHERE name = ?').get('cred-alpha') as { payload_enc: string };
    const rowBeta = conn.prepare('SELECT payload_enc FROM vault_credentials WHERE name = ?').get('cred-beta') as { payload_enc: string };
    conn.prepare('UPDATE vault_credentials SET payload_enc = ? WHERE name = ?').run(rowBeta.payload_enc, 'cred-alpha');
    conn.prepare('UPDATE vault_credentials SET payload_enc = ? WHERE name = ?').run(rowAlpha.payload_enc, 'cred-beta');
    assert.throws(() => kernel.decryptVaultCredentialPayload(conn, 'cred-alpha', { key }), /decryption failed/i);
    assert.throws(() => kernel.decryptVaultCredentialPayload(conn, 'cred-beta', { key }), /decryption failed/i);
    // Restore original payloads before subsequent tamper checks.
    conn.prepare('UPDATE vault_credentials SET payload_enc = ? WHERE name = ?').run(rowAlpha.payload_enc, 'cred-alpha');
    conn.prepare('UPDATE vault_credentials SET payload_enc = ? WHERE name = ?').run(rowBeta.payload_enc, 'cred-beta');
    assert.equal(kernel.decryptVaultCredentialPayload(conn, 'cred-alpha', { key }).payload.token, 'alpha-secret-token');

    // Attack 2: Rename credential directly in SQLite.
    conn.prepare('UPDATE vault_credentials SET name = ? WHERE name = ?').run('cred-alpha-renamed', 'cred-alpha');
    assert.throws(() => kernel.decryptVaultCredentialPayload(conn, 'cred-alpha-renamed', { key }), /decryption failed/i);
    conn.prepare('UPDATE vault_credentials SET name = ? WHERE name = ?').run('cred-alpha', 'cred-alpha-renamed');

    // Attack 3: Alter kind directly in SQLite.
    conn.prepare('UPDATE vault_credentials SET kind = ? WHERE name = ?').run('secret', 'cred-alpha');
    assert.throws(() => kernel.decryptVaultCredentialPayload(conn, 'cred-alpha', { key }), /decryption failed/i);
    conn.prepare('UPDATE vault_credentials SET kind = ? WHERE name = ?').run('token', 'cred-alpha');

    // Attack 4: Alter key_version directly in SQLite.
    conn.prepare('UPDATE vault_credentials SET key_version = 2 WHERE name = ?').run('cred-alpha');
    assert.throws(() => kernel.decryptVaultCredentialPayload(conn, 'cred-alpha', { key }), /decryption failed/i);
  } finally {
    conn.close();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('Missing-key fail-closed detector blocks regeneration when vault_credentials holds enc:v3: rows', () => {
  const prevMaster = process.env.KONOHA_MASTER_KEY;
  const prevDbPath = dbMod.DB_PATH;
  const { tmpDir, dbPath, conn } = createIsolatedDb('konoha-vault-missing-key-');
  try {
    delete process.env.KONOHA_MASTER_KEY;
    dbMod.DB_PATH = dbPath;
    kernel.resetVaultKeyCache();
    kernel.createVaultCredential(conn, { name: 'file-key-cred', kind: 'secret', payload: { value: 'v3-file-key-secret' } }, { dbPath });
    const keyFile = kernel.getKeyFilePath(dbPath);
    assert.equal(fs.existsSync(keyFile), true);
    conn.close();

    // Deleting .vault_key while enc:v3: rows exist must fail closed and refuse to recreate .vault_key.
    rmSyncWithRetry(keyFile, { force: true });
    kernel.resetVaultKeyCache();
    assert.throws(() => kernel.getVaultKey(dbPath), /Crypto vault key unavailable or corrupted/i);
    assert.equal(fs.existsSync(keyFile), false, 'Missing .vault_key must NOT be silently regenerated');

    // Master-key salt mode: create fresh DB under KONOHA_MASTER_KEY, delete .vault_salt, verify fail-closed.
    const saltDir = path.join(tmpDir, 'salt-install');
    fs.mkdirSync(saltDir, { recursive: true });
    const saltDbPath = path.join(saltDir, 'konoha.db');
    process.env.KONOHA_MASTER_KEY = 'phase2-master-key-fail-closed-check';
    dbMod.DB_PATH = saltDbPath;
    kernel.resetVaultKeyCache();
    const saltConn = dbMod.getConnection(saltDbPath, false);
    dbMod.setupSchema(saltConn);
    kernel.createVaultCredential(saltConn, { name: 'salt-cred', kind: 'secret', payload: { value: 'v3-salt-secret' } }, { dbPath: saltDbPath });
    saltConn.close();

    const saltFile = kernel.getSaltFilePath(saltDbPath);
    assert.equal(fs.existsSync(saltFile), true);
    rmSyncWithRetry(saltFile, { force: true });
    kernel.resetVaultKeyCache();
    assert.throws(() => kernel.getVaultKey(saltDbPath), /Crypto vault key unavailable or corrupted/i);
    assert.equal(fs.existsSync(saltFile), false, 'Missing .vault_salt must NOT be silently regenerated');
  } finally {
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    dbMod.DB_PATH = prevDbPath;
    kernel.resetVaultKeyCache();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('3-tier master key provider handles passphrase lock/unlock/TTL, mock os_keychain, and sidecar fallback', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-vault-provider-'));
  const dbPath = path.join(tmpDir, 'konoha.db');
  try {
    kernel.resetVaultKeyProviderState();

    // Passphrase tier: init, verify disk file leaks nothing, lock, wrong-pass fail, unlock, TTL auto-lock.
    const passphrase = 'correct-horse-battery-staple-2026';
    const initStatus = kernel.initializePassphraseMode(passphrase, { dbPath, ttlMs: 80 });
    assert.equal(initStatus.mode, 'passphrase');
    assert.equal(initStatus.locked, false);
    assert.equal(initStatus.initialized, true);
    assert.equal(kernel.isVaultLocked({ dbPath }), false);

    const kek1: Buffer = kernel.resolveVaultMasterKey({ dbPath });
    assert.equal(kek1.length, 32);
    const verifierPath = kernel.getPassphraseVerifierPath(dbPath);
    const verifierRaw = fs.readFileSync(verifierPath, 'utf8');
    assert.equal(verifierRaw.includes(passphrase), false, 'Verifier file must NEVER store passphrase');
    assert.equal(verifierRaw.includes(kek1.toString('hex')), false, 'Verifier file must NEVER store derived KEK');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(verifierPath).mode & 0o777, 0o600, 'Verifier file must have mode 0600');
    }

    kernel.lockVault({ dbPath });
    assert.equal(kernel.isVaultLocked({ dbPath }), true);
    assert.throws(() => kernel.resolveVaultMasterKey({ dbPath }), /VAULT_LOCKED/);
    assert.throws(() => kernel.unlockVaultWithPassphrase('wrong-passphrase', { dbPath }), /VAULT_INVALID_PASSPHRASE/);
    assert.equal(kernel.isVaultLocked({ dbPath }), true, 'Wrong passphrase must leave vault locked');

    const unlocked = kernel.unlockVaultWithPassphrase(passphrase, { dbPath, ttlMs: 60 });
    assert.equal(unlocked.locked, false);
    const kek2: Buffer = kernel.resolveVaultMasterKey({ dbPath });
    assert.equal(kek2.toString('hex'), kek1.toString('hex'), 'Unlocking with same passphrase must yield identical KEK');

    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(kernel.isVaultLocked({ dbPath }), true, 'Vault must auto-lock after TTL elapses');
    assert.throws(() => kernel.resolveVaultMasterKey({ dbPath }), /VAULT_LOCKED/);

    // OS Keychain tier with injectable mock adapter (available + strict unavailable + auto fallback).
    let storedMockKey: Buffer | null = null;
    const mockAdapter = {
      isAvailable: () => true,
      readMasterKey: () => (storedMockKey ? Buffer.from(storedMockKey) : null),
      writeMasterKey: (k: Buffer) => { storedMockKey = Buffer.from(k); }
    };
    const kcStatus = kernel.setVaultKeyMode('os_keychain', { dbPath, keychainAdapter: mockAdapter });
    assert.equal(kcStatus.mode, 'os_keychain');
    assert.equal(kcStatus.keychainAvailable, true);
    const kcKey1: Buffer = kernel.resolveVaultMasterKey({ dbPath, keychainAdapter: mockAdapter });
    const kcKey2: Buffer = kernel.resolveVaultMasterKey({ dbPath, keychainAdapter: mockAdapter });
    assert.equal(kcKey1.length, 32);
    assert.equal(kcKey2.toString('hex'), kcKey1.toString('hex'));

    const unavailableAdapter = {
      isAvailable: () => false,
      readMasterKey: () => null,
      writeMasterKey: () => {}
    };
    assert.throws(
      () => kernel.resolveVaultMasterKey({ dbPath, mode: 'os_keychain', keychainAdapter: unavailableAdapter }),
      /VAULT_KEYCHAIN_UNAVAILABLE/
    );

    const autoDir = path.join(tmpDir, 'auto-fallback');
    fs.mkdirSync(autoDir, { recursive: true });
    const autoDb = path.join(autoDir, 'konoha.db');
    const autoFallbackKey: Buffer = kernel.resolveVaultMasterKey({
      dbPath: autoDb,
      mode: 'auto',
      keychainAdapter: unavailableAdapter
    });
    assert.equal(autoFallbackKey.length, 32);

    const sidecarStatus = kernel.getVaultKeyStatus({ dbPath: autoDb, mode: 'sidecar' });
    assert.equal(sidecarStatus.mode, 'sidecar');
    assert.equal(sidecarStatus.locked, false);
    assert.equal(sidecarStatus.initialized, true);
  } finally {
    kernel.resetVaultKeyProviderState();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('Credential rotation, atomic rekey, and full transactional rollback on corrupted row', () => {
  const { tmpDir, conn } = createIsolatedDb('konoha-vault-rekey-');
  const key1 = crypto.randomBytes(32);
  const key2 = crypto.randomBytes(32);
  const key3 = crypto.randomBytes(32);
  try {
    kernel.createVaultCredential(conn, { name: 'svc-a', kind: 'api_key', payload: { apiKey: 'api-key-v1' } }, { key: key1 });
    kernel.createVaultCredential(conn, { name: 'svc-b', kind: 'token', payload: { token: 'token-b-v1' } }, { key: key1 });

    // Rotate svc-a from key_version 1 -> 2.
    const rotated = kernel.rotateVaultCredentialSecret(conn, 'svc-a', { apiKey: 'api-key-v2-rotated' }, { key: key1 });
    assert.equal(rotated.keyVersion, 2);
    assert.equal(kernel.decryptVaultCredentialPayload(conn, 'svc-a', { key: key1 }).payload.apiKey, 'api-key-v2-rotated');

    // Atomic rekey across all rows: key1 -> key2.
    const rekeyRes = kernel.rekeyVaultCredentials(conn, key1, key2);
    assert.equal(rekeyRes.rekeyedCount, 2);
    assert.equal(kernel.getVaultCredentialMeta(conn, 'svc-a').keyVersion, 3);
    assert.equal(kernel.getVaultCredentialMeta(conn, 'svc-b').keyVersion, 2);
    assert.equal(kernel.decryptVaultCredentialPayload(conn, 'svc-a', { key: key2 }).payload.apiKey, 'api-key-v2-rotated');
    assert.equal(kernel.decryptVaultCredentialPayload(conn, 'svc-b', { key: key2 }).payload.token, 'token-b-v1');
    assert.throws(() => kernel.decryptVaultCredentialPayload(conn, 'svc-a', { key: key1 }), /decryption failed/i);

    // Corrupt svc-b's ciphertext and verify rekeyVaultCredentials rolls back svc-a completely!
    const svcABefore = conn.prepare('SELECT payload_enc, key_version FROM vault_credentials WHERE name = ?').get('svc-a') as {
      payload_enc: string;
      key_version: number;
    };
    conn.prepare('UPDATE vault_credentials SET payload_enc = ? WHERE name = ?').run('enc:v3:corrupted-payload', 'svc-b');
    assert.throws(() => kernel.rekeyVaultCredentials(conn, key2, key3), /decryption failed/i);

    const svcAAfter = conn.prepare('SELECT payload_enc, key_version FROM vault_credentials WHERE name = ?').get('svc-a') as {
      payload_enc: string;
      key_version: number;
    };
    assert.equal(svcAAfter.key_version, svcABefore.key_version, 'Failed rekey must roll back key_version on healthy rows');
    assert.equal(svcAAfter.payload_enc, svcABefore.payload_enc, 'Failed rekey must roll back payload_enc on healthy rows');
    assert.equal(kernel.decryptVaultCredentialPayload(conn, 'svc-a', { key: key2 }).payload.apiKey, 'api-key-v2-rotated');
  } finally {
    conn.close();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('Policies, cascade delete, audit redaction, schema v11 -> v12 upgrade, and backup/restore round-trip', () => {
  const prevMaster = process.env.KONOHA_MASTER_KEY;
  const prevDbPath = dbMod.DB_PATH;
  const { tmpDir, dbPath, conn } = createIsolatedDb('konoha-vault-lifecycle-');
  const key = crypto.randomBytes(32);
  try {
    // Policies CRUD + cascade delete.
    kernel.createVaultCredential(
      conn,
      {
        name: 'deploy-cred',
        kind: 'ssh_key',
        payload: { privateKeyPem: '-----BEGIN OPENSSH PRIVATE KEY-----\ntestkey\n-----END OPENSSH PRIVATE KEY-----', username: 'ops' },
        policies: [{ toolName: 'ssh', commandPattern: 'uptime*', requireHitl: false, maxTtlSeconds: 120 }]
      },
      { key }
    );
    const extraPolicy = kernel.upsertVaultPolicy(conn, {
      credentialName: 'deploy-cred',
      toolName: 'rsync',
      commandPattern: '--dry-run*',
      requireHitl: true,
      maxTtlSeconds: 60
    });
    assert.equal(kernel.listVaultPolicies(conn, 'deploy-cred').length, 2);
    assert.equal(kernel.deleteVaultPolicy(conn, extraPolicy.id).deleted, true);
    assert.equal(kernel.listVaultPolicies(conn, 'deploy-cred').length, 1);

    const updated = kernel.updateVaultCredentialMetaAndPolicy(conn, 'deploy-cred', {
      description: 'Updated deploy key',
      approvalMode: 'always_ask',
      policies: [{ toolName: 'scp', commandPattern: 'artifacts/*', requireHitl: true }]
    });
    assert.equal(updated.approvalMode, 'always_ask');
    assert.equal(kernel.listVaultPolicies(conn, 'deploy-cred').length, 1);

    assert.equal(kernel.deleteVaultCredential(conn, 'deploy-cred').deleted, true);
    assert.equal(kernel.listVaultPolicies(conn, 'deploy-cred').length, 0, 'Deleting credential must cascade vault_policies');

    // Audit redaction strips Bearer tokens, AKIA keys, and PEM private keys before SQLite persistence.
    const audit = kernel.recordVaultAudit(conn, {
      credentialName: 'deploy-cred',
      kind: 'api_key',
      toolName: 'curl',
      targetHost: 'api.example.test',
      commandSummary: 'curl -H "Authorization: Bearer super_secret_token_999999" --key AKIAIOSFODNN7EXAMPLE',
      actorClient: 'antigravity',
      actorAgent: 'anbu',
      sessionId: 'sess-1',
      decision: 'allowed',
      exitCode: 0,
      redactionHits: 2,
      errorSummary: 'leaked -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----'
    });
    assert.equal(audit.commandSummary.includes('super_secret_token_999999'), false);
    assert.equal(audit.commandSummary.includes('AKIAIOSFODNN7EXAMPLE'), false);
    assert.equal(audit.errorSummary.includes('MIIEowIBAAKCAQEA'), false);
    const listedAudit = kernel.listVaultAudit(conn, { credentialName: 'deploy-cred', limit: 10 });
    assert.equal(listedAudit.length, 1);
    assert.equal(listedAudit[0].commandSummary.includes('super_secret_token_999999'), false);
    assert.equal(listedAudit[0].errorSummary.includes('MIIEowIBAAKCAQEA'), false);

    // Schema v11 -> v12 upgrade path.
    const v11DbPath = path.join(tmpDir, 'v11-upgrade.db');
    const v11Conn = dbMod.getConnection(v11DbPath, false);
    dbMod.setupSchema(v11Conn);
    v11Conn.exec('DROP TABLE vault_policies; DROP TABLE vault_audit; DROP TABLE vault_credentials; PRAGMA user_version = 11;');
    assert.equal(kernel.dbSchemaFacade.getCurrentUserVersion(v11Conn), 11);
    dbMod.setupSchema(v11Conn);
    assert.equal(kernel.dbSchemaFacade.getCurrentUserVersion(v11Conn), kernel.dbSchemaFacade.CURRENT_SCHEMA_VERSION);
    const v12Tables = new Set(
      (v11Conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((r) => r.name)
    );
    assert.ok(v12Tables.has('vault_credentials') && v12Tables.has('vault_policies') && v12Tables.has('vault_audit'));
    v11Conn.close();

    // Backup & staged restore round-trip preserves enc:v3: rows + .vault_key/.vault_salt sidecars.
    delete process.env.KONOHA_MASTER_KEY;
    const srcDir = path.join(tmpDir, 'bkp-src');
    fs.mkdirSync(srcDir, { recursive: true });
    const srcDb = path.join(srcDir, 'konoha.db');
    dbMod.DB_PATH = srcDb;
    kernel.resetVaultKeyCache();
    const srcConn = dbMod.getConnection(srcDb, false);
    dbMod.setupSchema(srcConn);
    kernel.createVaultCredential(
      srcConn,
      { name: 'restore-cred', kind: 'token', payload: { token: 'restored-roundtrip-token-777' } },
      { dbPath: srcDb }
    );
    srcConn.close();

    const backupFile = path.join(tmpDir, 'backups', 'vault_snap.db');
    const bkpRes = dbMod.backupDatabase(backupFile, srcDb, true);
    assert.equal(bkpRes.success, true);
    assert.equal(fs.existsSync(`${backupFile}.vault_key`), true);

    const restoreDir = path.join(tmpDir, 'bkp-restored');
    fs.mkdirSync(restoreDir, { recursive: true });
    const restoreDb = path.join(restoreDir, 'konoha.db');
    const recRes = kernel.dbRecovery.restoreDatabase({ dbPath: restoreDb, backupPath: backupFile, force: true });
    assert.equal(recRes.restored, true);
    assert.ok(recRes.restoredSidecars.includes('.vault_key'));

    dbMod.DB_PATH = restoreDb;
    kernel.resetVaultKeyCache();
    const restoredConn = dbMod.getConnection(restoreDb, false);
    const decryptedRestored = kernel.decryptVaultCredentialPayload(restoredConn, 'restore-cred', { dbPath: restoreDb });
    assert.equal(decryptedRestored.payload.token, 'restored-roundtrip-token-777');
    restoredConn.close();
  } finally {
    conn.close();
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    dbMod.DB_PATH = prevDbPath;
    kernel.resetVaultKeyCache();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('C2 fail-closed os_keychain reads refuse overwrite on locked error or existing enc:v3: rows', () => {
  const { tmpDir, dbPath, conn } = createIsolatedDb('konoha-vault-c2-');
  const originalKey = crypto.randomBytes(32);
  try {
    kernel.createVaultCredential(
      conn,
      { name: 'kc-protected', kind: 'token', payload: { token: 'kc-secret-token' } },
      { key: originalKey, dbPath }
    );
    conn.close();

    let writeCalled = false;
    const lockedAdapter = {
      isAvailable: () => true,
      readMasterKey: () => { throw new Error('VAULT_KEYCHAIN_LOCKED: keychain locked'); },
      writeMasterKey: () => { writeCalled = true; }
    };
    assert.throws(
      () => kernel.resolveVaultMasterKey({ dbPath, mode: 'os_keychain', keychainAdapter: lockedAdapter }),
      /VAULT_KEYCHAIN_LOCKED/
    );
    assert.equal(writeCalled, false, 'Transient keychain error must never trigger writeMasterKey');

    const missingKeyAdapter = {
      isAvailable: () => true,
      readMasterKey: () => null,
      writeMasterKey: () => { writeCalled = true; }
    };
    assert.throws(
      () => kernel.resolveVaultMasterKey({ dbPath, mode: 'os_keychain', keychainAdapter: missingKeyAdapter }),
      /VAULT_KEYCHAIN_MISSING_KEY/
    );
    assert.equal(writeCalled, false, 'Missing keychain key with enc:v3: rows must refuse regeneration');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('M6 KDF params (32768 new + 16384 legacy fallback), L4a symlinked mode file, and L5 policy guard', () => {
  const { tmpDir, dbPath, conn } = createIsolatedDb('konoha-vault-m6-l4a-l5-');
  const key = crypto.randomBytes(32);
  try {
    // M6: New passphrase verifier persists { N: 32768, r: 8, p: 1 }
    const pass = 'kdf-upgrade-passphrase-2026';
    kernel.initializePassphraseMode(pass, { dbPath, ttlMs: 30_000 });
    const verifierPath = kernel.getPassphraseVerifierPath(dbPath);
    const persisted = JSON.parse(fs.readFileSync(verifierPath, 'utf8')) as {
      kdf?: { N: number; r: number; p: number };
    };
    assert.deepEqual(persisted.kdf, { N: 32768, r: 8, p: 1 });

    // M6: Legacy verifier missing kdf still unlocks with { N: 16384, r: 8, p: 1 }
    const legacyDir = path.join(tmpDir, 'legacy-kdf');
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacyDb = path.join(legacyDir, 'konoha.db');
    const legacySalt = crypto.randomBytes(32);
    const legacyKek = crypto.scryptSync(pass, legacySalt, 32, { N: 16384, r: 8, p: 1 });
    const legacyVerify = crypto.createHmac('sha256', legacyKek).update('konoha-vault-passphrase-verify-v1').digest('hex');
    fs.writeFileSync(
      kernel.getPassphraseVerifierPath(legacyDb),
      JSON.stringify({
        version: 1,
        mode: 'passphrase',
        saltHex: legacySalt.toString('hex'),
        verifyHashHex: legacyVerify,
        ttlMs: 60_000
      }),
      { mode: 0o600 }
    );
    const legacyStatus = kernel.unlockVaultWithPassphrase(pass, { dbPath: legacyDb });
    assert.equal(legacyStatus.locked, false);

    // L4a: Symlinked .vault_key_mode.json must be rejected
    const symDir = path.join(tmpDir, 'sym-mode');
    fs.mkdirSync(symDir, { recursive: true });
    const symDb = path.join(symDir, 'konoha.db');
    const targetMode = path.join(tmpDir, 'evil-mode.json');
    fs.writeFileSync(targetMode, JSON.stringify({ version: 1, mode: 'sidecar' }), 'utf8');
    fs.symlinkSync(targetMode, path.join(symDir, '.vault_key_mode.json'));
    assert.throws(() => kernel.getVaultKeyStatus({ dbPath: symDb }), /symbolic link/i);

    // L5: Cross-credential upsertVaultPolicy ID collision must throw VAULT_POLICY_CONFLICT
    kernel.createVaultCredential(conn, { name: 'cred-one', kind: 'token', payload: { token: 'tok-1' } }, { key });
    kernel.createVaultCredential(conn, { name: 'cred-two', kind: 'token', payload: { token: 'tok-2' } }, { key });
    const polOne = kernel.upsertVaultPolicy(conn, {
      id: 'shared-policy-id',
      credentialName: 'cred-one',
      toolName: 'http',
      commandPattern: 'GET *'
    });
    assert.throws(
      () =>
        kernel.upsertVaultPolicy(conn, {
          id: polOne.id,
          credentialName: 'cred-two',
          toolName: 'curl',
          commandPattern: '*'
        }),
      /VAULT_POLICY_CONFLICT/
    );
    const credOnePolicies = kernel.listVaultPolicies(conn, 'cred-one');
    assert.equal(credOnePolicies.length, 1);
    assert.equal(credOnePolicies[0].toolName, 'http');

    // M19: IPv4 CIDR matching in listVaultCredentialsMeta (reusing @konoha/primitives)
    kernel.createVaultCredential(conn, {
      name: 'cidr-subnet',
      kind: 'ssh_key',
      payload: { privateKeyPem: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----', username: 'ops' },
      allowedHosts: ['10.20.0.0/16']
    }, { key });
    const cidrMatches = kernel.listVaultCredentialsMeta(conn, { host: '10.20.1.5' });
    assert.equal(cidrMatches.some((m: { name: string }) => m.name === 'cidr-subnet'), true);
    const cidrMisses = kernel.listVaultCredentialsMeta(conn, { host: '10.21.1.5' });
    assert.equal(cidrMisses.some((m: { name: string }) => m.name === 'cidr-subnet'), false);

    // L1: Strict ISO 8601 expiresAt validation on create and update
    for (const badExpiry of ['not-a-date', '2026-02-30T00:00:00Z', '2027-01-01', 'January 1, 2030', 12345 as unknown as string]) {
      assert.throws(
        () => kernel.createVaultCredential(conn, { name: 'bad-exp-create', kind: 'token', payload: { token: 'tok-x' }, expiresAt: badExpiry }, { key }),
        /VAULT_INVALID_INPUT/
      );
      assert.throws(
        () => kernel.updateVaultCredentialMetaAndPolicy(conn, 'cred-one', { expiresAt: badExpiry }),
        /VAULT_INVALID_INPUT/
      );
    }
    const validUpdated = kernel.updateVaultCredentialMetaAndPolicy(conn, 'cred-one', { expiresAt: '2027-06-15T12:30:00+07:00' });
    assert.equal(validUpdated.expiresAt, '2027-06-15T12:30:00+07:00');
  } finally {
    kernel.resetVaultKeyProviderState();
    conn.close();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});
