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
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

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
    const setupConnA = dbMod.getConnection(dbPathA, false);
    try {
      dbMod.setupSchema(setupConnA);
    } finally {
      setupConnA.close();
    }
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
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
});

test('Salt-loss fails loudly when DB or sibling config.json has enc:v2 secrets and refuses to auto-create .vault_salt', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_vault_salt_loss_'));
  const dbMod = require(path.join(REPO_ROOT, 'dist', 'src', 'db.js'));
  const kernel = require(path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'index.js'));
  const prevDbPath = dbMod.DB_PATH;
  const prevMaster = process.env.KONOHA_MASTER_KEY;

  try {
    // Install with SQLite bridges enc:v2 secret
    const dbDir = path.join(tmpRoot, 'db-install');
    fs.mkdirSync(dbDir, { recursive: true });
    const dbPath = path.join(dbDir, 'konoha.db');
    const saltPath = path.join(dbDir, '.vault_salt');

    process.env.KONOHA_MASTER_KEY = TEST_MASTER_KEY;
    dbMod.DB_PATH = dbPath;
    kernel.resetVaultKeyCache();
    const conn = dbMod.getConnection(dbPath, false);
    dbMod.setupSchema(conn);
    conn.close();

    kernel.dbBridges.upsertBridge(
      { name: 'salt-loss-bridge', port: 11441, provider: 'openai', enabled: true, apiKey: 'sk-salt-loss-secret-value' },
      dbPath
    );
    const readConn = dbMod.getConnection(dbPath, false);
    const row = readConn.prepare('SELECT api_key FROM bridges WHERE name = ?').get('salt-loss-bridge') as { api_key: string };
    readConn.close();
    assert.ok(row.api_key.startsWith('enc:v2:'));
    assert.equal(fs.existsSync(saltPath), true);

    // Delete .vault_salt and clear cache -> must fail loudly without recreating .vault_salt
    fs.rmSync(saltPath, { force: true });
    kernel.resetVaultKeyCache();

    assert.throws(
      () => kernel.getVaultKey(),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Crypto vault key unavailable or corrupted/i);
        assert.ok(err.message.includes(saltPath), `Expected error to name ${saltPath}, got: ${err.message}`);
        assert.match(err.message, /restore/i);
        return true;
      }
    );
    assert.equal(fs.existsSync(saltPath), false, 'getVaultKey must NOT auto-create .vault_salt when DB holds enc:v2 secrets');

    assert.throws(
      () => kernel.decryptSecret(row.api_key),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Crypto vault key unavailable or corrupted/i);
        assert.ok(err.message.includes(saltPath));
        assert.match(err.message, /restore/i);
        return true;
      }
    );
    assert.equal(fs.existsSync(saltPath), false, 'decryptSecret must NOT auto-create .vault_salt');

    // Sibling config.json containing enc:v2 secret without DB secrets also blocks auto-creation
    const cfgDir = path.join(tmpRoot, 'cfg-install');
    fs.mkdirSync(cfgDir, { recursive: true });
    const cfgDbPath = path.join(cfgDir, 'konoha.db');
    const cfgSaltPath = path.join(cfgDir, '.vault_salt');
    fs.writeFileSync(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({ telegram: { bot_token: row.api_key } }, null, 2),
      'utf8'
    );
    dbMod.DB_PATH = cfgDbPath;
    kernel.resetVaultKeyCache();
    assert.throws(
      () => kernel.encryptSecret('new-secret'),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Crypto vault key unavailable or corrupted/i);
        assert.ok(err.message.includes(cfgSaltPath));
        return true;
      }
    );
    assert.equal(fs.existsSync(cfgSaltPath), false, 'Must NOT auto-create .vault_salt when sibling config.json has enc:v2 secrets');

    // Auto-created salt on fresh install + subsequent enc:v2 decrypt failure names saltPath and restore guidance
    const freshDir = path.join(tmpRoot, 'fresh-install');
    fs.mkdirSync(freshDir, { recursive: true });
    const freshDbPath = path.join(freshDir, 'konoha.db');
    const freshSaltPath = path.join(freshDir, '.vault_salt');
    dbMod.DB_PATH = freshDbPath;
    kernel.resetVaultKeyCache();
    const freshKey = kernel.getVaultKey();
    assert.equal(freshKey.length, 32);
    assert.equal(fs.existsSync(freshSaltPath), true);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(freshSaltPath).mode & 0o777, 0o600);
    }
    assert.throws(
      () => kernel.decryptSecret(row.api_key),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Crypto vault key unavailable or corrupted/i);
        assert.ok(err.message.includes(freshSaltPath), `Expected error to name ${freshSaltPath}, got: ${err.message}`);
        assert.match(err.message, /restore/i);
        return true;
      }
    );
  } finally {
    dbMod.DB_PATH = prevDbPath;
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    kernel.resetVaultKeyCache();
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
});

test('Backup and restore flows preserve .vault_salt and .vault_key with POSIX 0600 mode (kernel + konoha db CLI)', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_vault_sidecars_'));
  const dbMod = require(path.join(REPO_ROOT, 'dist', 'src', 'db.js'));
  const kernel = require(path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'index.js'));
  const migrationSafety = require(path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'db_migration_safety.js'));
  const cliPath = path.join(REPO_ROOT, 'dist', 'bin', 'cli.js');
  const prevDbPath = dbMod.DB_PATH;
  const prevMaster = process.env.KONOHA_MASTER_KEY;

  try {
    const srcDir = path.join(tmpRoot, 'source-home');
    fs.mkdirSync(srcDir, { recursive: true });
    const srcDb = path.join(srcDir, 'konoha.db');
    const srcSalt = path.join(srcDir, '.vault_salt');
    const srcKey = path.join(srcDir, '.vault_key');

    process.env.KONOHA_MASTER_KEY = TEST_MASTER_KEY;
    dbMod.DB_PATH = srcDb;
    kernel.resetVaultKeyCache();
    const conn = dbMod.getConnection(srcDb, false);
    dbMod.setupSchema(conn);
    conn.close();

    // Initialize both .vault_key and .vault_salt on source install before writing enc:v2 secrets
    delete process.env.KONOHA_MASTER_KEY;
    kernel.resetVaultKeyCache();
    kernel.getVaultKey();
    process.env.KONOHA_MASTER_KEY = TEST_MASTER_KEY;
    kernel.resetVaultKeyCache();

    const expectedSecret = 'sk-backup-restore-roundtrip-secret';
    kernel.dbBridges.upsertBridge(
      { name: 'backup-bridge', port: 11442, provider: 'openai', enabled: true, apiKey: expectedSecret },
      srcDb
    );
    assert.equal(fs.existsSync(srcSalt), true);
    assert.equal(fs.existsSync(srcKey), true);
    const origSaltHex = fs.readFileSync(srcSalt, 'utf8');
    const origKeyHex = fs.readFileSync(srcKey, 'utf8');

    // Kernel backupDatabase + restoreDatabase into clean target
    const backupFile = path.join(tmpRoot, 'backups', 'snap1.db');
    const bkpRes = dbMod.backupDatabase(backupFile, srcDb, true);
    assert.equal(bkpRes.success, true);
    assert.equal(fs.existsSync(`${backupFile}.vault_salt`), true);
    assert.equal(fs.existsSync(`${backupFile}.vault_key`), true);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(`${backupFile}.vault_salt`).mode & 0o777, 0o600);
      assert.equal(fs.statSync(`${backupFile}.vault_key`).mode & 0o777, 0o600);
    }

    const restoreTargetDir = path.join(tmpRoot, 'restored-clean');
    fs.mkdirSync(restoreTargetDir, { recursive: true });
    const restoreTargetDb = path.join(restoreTargetDir, 'konoha.db');
    const recRes = kernel.dbRecovery.restoreDatabase({ dbPath: restoreTargetDb, backupPath: backupFile, force: true });
    assert.equal(recRes.restored, true);
    assert.deepEqual(recRes.restoredSidecars, ['.vault_salt', '.vault_key']);
    assert.equal(fs.readFileSync(path.join(restoreTargetDir, '.vault_salt'), 'utf8'), origSaltHex);
    assert.equal(fs.readFileSync(path.join(restoreTargetDir, '.vault_key'), 'utf8'), origKeyHex);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(restoreTargetDir, '.vault_salt')).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.join(restoreTargetDir, '.vault_key')).mode & 0o777, 0o600);
    }

    dbMod.DB_PATH = restoreTargetDb;
    kernel.resetVaultKeyCache();
    const restoredBridges = kernel.dbBridges.listBridges(restoreTargetDb) as Array<{ name: string; apiKey?: string }>;
    const restoredBridge = restoredBridges.find((b) => b.name === 'backup-bridge');
    assert.ok(restoredBridge, 'Restored DB must include backup-bridge');
    assert.equal(restoredBridge.apiKey, expectedSecret, 'Restored DB + .vault_salt must decrypt secret cleanly');

    // Pre-migration backup + restoreFromVerifiedBackupFile preserves sidecars
    const migConn = dbMod.getConnection(srcDb, false);
    const migBk = migrationSafety.createAndVerifyPreMigrationBackup(migConn, null, {
      currentVersion: 1,
      targetVersion: 999
    });
    migConn.close();
    assert.equal(migBk.created, true);
    assert.ok(migBk.backupPath);
    assert.equal(fs.existsSync(`${migBk.backupPath}.vault_salt`), true);
    assert.equal(fs.existsSync(`${migBk.backupPath}.vault_key`), true);

    const migRestoreDir = path.join(tmpRoot, 'mig-restore');
    fs.mkdirSync(migRestoreDir, { recursive: true });
    const migRestoreDb = path.join(migRestoreDir, 'konoha.db');
    migrationSafety.restoreFromVerifiedBackupFile(migRestoreDb, migBk.backupPath);
    assert.equal(fs.readFileSync(path.join(migRestoreDir, '.vault_salt'), 'utf8'), origSaltHex);
    assert.equal(fs.readFileSync(path.join(migRestoreDir, '.vault_key'), 'utf8'), origKeyHex);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(migRestoreDir, '.vault_salt')).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.join(migRestoreDir, '.vault_key')).mode & 0o777, 0o600);
    }

    // CLI konoha db backup + konoha db restore after salt loss
    const cliBackupFile = path.join(tmpRoot, 'cli-backups', 'cli_snap.db');
    const cliBackupOut = execFileSync(process.execPath, [
      cliPath, 'db', 'backup', srcDb, '--to', cliBackupFile
    ], {
      env: { ...process.env, HOME: srcDir, KONOHA_DB_PATH: srcDb, KONOHA_MASTER_KEY: TEST_MASTER_KEY },
      encoding: 'utf8'
    });
    assert.match(cliBackupOut, /\.vault_salt/);
    assert.equal(fs.existsSync(`${cliBackupFile}.vault_salt`), true);
    assert.equal(fs.existsSync(`${cliBackupFile}.vault_key`), true);

    fs.rmSync(srcSalt, { force: true });
    fs.rmSync(srcKey, { force: true });
    const cliRestoreOut = execFileSync(process.execPath, [
      cliPath, 'db', 'restore', srcDb, '--from', cliBackupFile, '--force'
    ], {
      env: { ...process.env, HOME: srcDir, KONOHA_DB_PATH: srcDb, KONOHA_MASTER_KEY: TEST_MASTER_KEY },
      encoding: 'utf8'
    });
    assert.match(cliRestoreOut, /\.vault_salt/);
    assert.equal(fs.readFileSync(srcSalt, 'utf8'), origSaltHex);
    assert.equal(fs.readFileSync(srcKey, 'utf8'), origKeyHex);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(srcSalt).mode & 0o777, 0o600);
      assert.equal(fs.statSync(srcKey).mode & 0o777, 0o600);
    }
    dbMod.DB_PATH = srcDb;
    kernel.resetVaultKeyCache();
    const afterCliBridges = kernel.dbBridges.listBridges(srcDb) as Array<{ name: string; apiKey?: string }>;
    const afterCliBridge = afterCliBridges.find((b) => b.name === 'backup-bridge');
    assert.ok(afterCliBridge);
    assert.equal(afterCliBridge.apiKey, expectedSecret);

    // Simulated atomic failure must leave live DB and .vault_salt untouched
    assert.throws(
      () => kernel.dbRecovery.restoreDatabase({ dbPath: srcDb, backupPath: cliBackupFile, force: true, _simulateAtomicFailure: true }),
      /Simulated atomic replacement failure/
    );
    assert.equal(fs.readFileSync(srcSalt, 'utf8'), origSaltHex);
    assert.equal(fs.readFileSync(srcKey, 'utf8'), origKeyHex);

    // Symlinked backup sidecar must be rejected BEFORE touching live DB or .vault_salt
    if (process.platform !== 'win32') {
      const symDir = path.join(tmpRoot, 'sym-bad-bkp');
      fs.mkdirSync(symDir, { recursive: true });
      const symBkp = path.join(symDir, 'bad_sidecar.db');
      fs.copyFileSync(cliBackupFile, symBkp);
      fs.symlinkSync(srcSalt, `${symBkp}.vault_salt`, 'file');
      assert.throws(
        () => kernel.dbRecovery.restoreDatabase({ dbPath: srcDb, backupPath: symBkp, force: true }),
        /Refusing symbolic link vault sidecar/
      );
      assert.equal(fs.readFileSync(srcSalt, 'utf8'), origSaltHex);
    }
  } finally {
    dbMod.DB_PATH = prevDbPath;
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    kernel.resetVaultKeyCache();
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
});

test('File-key mode (.vault_key) fails closed when missing while enc:v2 secrets exist and restores cleanly', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_vault_key_loss_'));
  const dbMod = require(path.join(REPO_ROOT, 'dist', 'src', 'db.js'));
  const kernel = require(path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'index.js'));
  const prevDbPath = dbMod.DB_PATH;
  const prevMaster = process.env.KONOHA_MASTER_KEY;

  try {
    delete process.env.KONOHA_MASTER_KEY;
    const dbDir = path.join(tmpRoot, 'file-key-install');
    fs.mkdirSync(dbDir, { recursive: true });
    const dbPath = path.join(dbDir, 'konoha.db');
    const keyPath = path.join(dbDir, '.vault_key');

    dbMod.DB_PATH = dbPath;
    kernel.resetVaultKeyCache();
    const initConn = dbMod.getConnection(dbPath, false);
    dbMod.setupSchema(initConn);
    initConn.close();

    // Fresh install without enc:v2 secrets still creates mode-0600 .vault_key cleanly
    const secretVal = 'sk-file-key-mode-secret-2026';
    kernel.dbBridges.upsertBridge(
      { name: 'file-key-bridge', port: 11443, provider: 'openai', enabled: true, apiKey: secretVal },
      dbPath
    );
    assert.equal(fs.existsSync(keyPath), true, 'Fresh install must create .vault_key');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600, '.vault_key must have POSIX mode 0600');
    }
    const readConn = dbMod.getConnection(dbPath, false);
    const row = readConn.prepare('SELECT api_key FROM bridges WHERE name = ?').get('file-key-bridge') as { api_key: string };
    readConn.close();
    assert.ok(row.api_key.startsWith('enc:v2:'));

    const backupFile = path.join(tmpRoot, 'backups', 'file_key_snap.db');
    dbMod.backupDatabase(backupFile, dbPath, true);

    // Delete .vault_key and clear cache -> must fail closed naming .vault_key and NOT recreate it
    fs.rmSync(keyPath, { force: true });
    kernel.resetVaultKeyCache();

    for (const fn of [
      () => kernel.getVaultKey(),
      () => kernel.encryptSecret('another-secret'),
      () => kernel.decryptSecret(row.api_key)
    ]) {
      assert.throws(fn, (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Crypto vault key unavailable or corrupted/i);
        assert.ok(err.message.includes(keyPath), `Expected error to name ${keyPath}, got: ${err.message}`);
        assert.match(err.message, /konoha db restore/i);
        return true;
      });
      assert.equal(fs.existsSync(keyPath), false, 'Must NOT silently create .vault_key when DB has enc:v2 secrets');
    }

    // Fresh DB with prose mentioning enc:v2: in skill_chunks (corpus table) OR incomplete prose in projects must NOT false-trigger lockout
    const proseDir = path.join(tmpRoot, 'file-key-prose-only');
    fs.mkdirSync(proseDir, { recursive: true });
    const proseDbPath = path.join(proseDir, 'konoha.db');
    dbMod.DB_PATH = proseDbPath;
    kernel.resetVaultKeyCache();
    const proseConn = dbMod.getConnection(proseDbPath, false);
    try {
      dbMod.setupSchema(proseConn);
      proseConn.prepare('INSERT OR REPLACE INTO skills (name, skill_name, type, content) VALUES (?, ?, ?, ?)')
        .run('antislop', 'antislop', 'skill', `Docs reference enc:v2: prefix and ${row.api_key}`);
      proseConn.prepare('INSERT INTO skill_chunks (skill_name, chunk_index, chunk_text) VALUES (?, ?, ?)')
        .run('antislop', 0, `Docs mention ${row.api_key} and enc:v2: formats.`);
      proseConn.prepare('INSERT OR REPLACE INTO projects (project_hash, project_path, project_name, context_summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run('hash1', '/tmp/demo', 'demo', 'Prose notes about enc:v2: prefix without valid hex envelope', '2026-01-01', '2026-01-01');
    } finally {
      proseConn.close();
    }
    assert.equal(kernel.getVaultKey().length, 32, 'Corpus table prose and non-envelope text mentioning enc:v2: must not block initial .vault_key creation');

    // Sibling config.json containing enc:v2 also blocks .vault_key auto-creation in file-key mode
    const cfgDir = path.join(tmpRoot, 'file-key-cfg');
    fs.mkdirSync(cfgDir, { recursive: true });
    const cfgKeyPath = path.join(cfgDir, '.vault_key');
    fs.writeFileSync(path.join(cfgDir, 'config.json'), JSON.stringify({ bot_token: row.api_key }), 'utf8');
    dbMod.DB_PATH = path.join(cfgDir, 'konoha.db');
    kernel.resetVaultKeyCache();
    assert.throws(
      () => kernel.getVaultKey(),
      (err: unknown) => err instanceof Error && err.message.includes(cfgKeyPath) && /restore/i.test(err.message)
    );
    assert.equal(fs.existsSync(cfgKeyPath), false, 'Must NOT auto-create .vault_key when sibling config.json has enc:v2 secrets');

    // Fresh dir where .vault_key was auto-created also fails cleanly on orphaned enc:v2 payload
    const autoDir = path.join(tmpRoot, 'file-key-auto-created');
    fs.mkdirSync(autoDir, { recursive: true });
    const autoKeyPath = path.join(autoDir, '.vault_key');
    dbMod.DB_PATH = path.join(autoDir, 'konoha.db');
    kernel.resetVaultKeyCache();
    assert.equal(kernel.getVaultKey().length, 32);
    assert.equal(fs.existsSync(autoKeyPath), true);
    assert.throws(
      () => kernel.decryptSecret(row.api_key),
      (err: unknown) => err instanceof Error && err.message.includes(autoKeyPath) && /restore/i.test(err.message)
    );

    // Restoring backup recovers .vault_key and decrypts cleanly
    dbMod.DB_PATH = dbPath;
    kernel.resetVaultKeyCache();
    const restored = kernel.dbRecovery.restoreDatabase({ dbPath, backupPath: backupFile, force: true });
    assert.equal(restored.restored, true);
    assert.equal(fs.existsSync(keyPath), true);
    assert.equal(kernel.decryptSecret(row.api_key), secretVal);
  } finally {
    dbMod.DB_PATH = prevDbPath;
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    kernel.resetVaultKeyCache();
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
});
