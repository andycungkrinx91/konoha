#!/usr/bin/env node
/**
 * Phase P1 Verification Suite:
 * - C1: Atomic mode-aware rekey across sidecar (incl. bridges, webhooks, telegram_config, config.json),
 *       os_keychain (vault_credentials only), and passphrase (vault_credentials + RAM KEK + verifier),
 *       plus full rollback on DB failure and KONOHA_MASTER_KEY refusal.
 * - H4: Safe initializePassphraseMode (duplicate init & existing-rows refusal),
 *       HTTP 409/400 + rate-limiting on POST /api/v1/vault/unlock, and CLI unlock --init refusal.
 */

'use strict';

const test = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto: typeof import('node:crypto') = require('node:crypto');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { createMockReq, createMockRes } = require('./helpers/security_audit_shared.ts');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI_ENTRY = path.join(REPO_ROOT, 'dist', 'bin', 'cli.js');
const kernel = require(path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'index.js'));
const adapters = require(path.join(REPO_ROOT, 'packages', 'adapters', 'dist', 'index.js'));
const dbMod = require(path.join(REPO_ROOT, 'dist', 'src', 'db.js'));

function setupIsolatedEnv(prefix: string): {
  tmpDir: string;
  konohaDir: string;
  dbPath: string;
  authFile: string;
  configPath: string;
  conn: ReturnType<typeof dbMod.getConnection>;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const konohaDir = path.join(tmpDir, '.konoha');
  fs.mkdirSync(konohaDir, { recursive: true });
  const dbPath = path.join(konohaDir, 'konoha.db');
  const authFile = path.join(konohaDir, 'web_auth.json');
  const configPath = path.join(konohaDir, 'config.json');
  const conn = dbMod.getConnection(dbPath, false);
  dbMod.setupSchema(conn);
  return { tmpDir, konohaDir, dbPath, authFile, configPath, conn };
}

function seedSharedSidecarSecrets(
  conn: ReturnType<typeof dbMod.getConnection>,
  dbPath: string,
  configPath: string
): {
  oldKey: Buffer;
  bridgeSecret: string;
  webhookSecret: string;
  tgToken: string;
  tgWebhookSecret: string;
  cfgOpenAiKey: string;
} {
  dbMod.DB_PATH = dbPath;
  kernel.resetVaultKeyCache();
  const oldKey = Buffer.from(kernel.getVaultKey(dbPath));
  const bridgeSecret = 'sk-bridge-sidecar-rekey-111';
  const webhookSecret = 'wh-token-sidecar-rekey-222';
  const tgToken = '123456:tg-bot-token-rekey-333';
  const tgWebhookSecret = 'tg-wh-secret-rekey-444';
  const cfgOpenAiKey = 'sk-openai-config-rekey-555';

  kernel.createVaultCredential(
    conn,
    { name: 'sidecar-cred', kind: 'api_key', payload: { apiKey: 'cred-secret-sidecar-000' } },
    { key: oldKey, dbPath }
  );

  conn.prepare(
    'INSERT INTO bridges (name, port, provider, enabled, target_url, api_key) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('test-bridge', 11450, 'openai', 1, 'https://api.openai.com/v1', kernel.encryptSecret(bridgeSecret));

  conn.prepare(
    'INSERT INTO webhooks (id, name, url, enabled, auth_type, auth_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run('wh-1', 'ci-hook', 'https://hooks.example.test/ci', 1, 'bearer', kernel.encryptSecret(webhookSecret), '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');

  conn.prepare(
    'INSERT OR REPLACE INTO telegram_config (id, enabled, mode, transport, bot_token, chat_id, webhook_secret, updated_at) VALUES (1, 1, ?, ?, ?, ?, ?, ?)'
  ).run('two_way', 'polling', kernel.encryptSecret(tgToken), '999', kernel.encryptSecret(tgWebhookSecret), '2026-01-01T00:00:00Z');

  fs.writeFileSync(
    configPath,
    JSON.stringify({ openai_api_key: kernel.encryptSecret(cfgOpenAiKey), ui_port: 1404 }, null, 2),
    { mode: 0o600 }
  );

  return { oldKey, bridgeSecret, webhookSecret, tgToken, tgWebhookSecret, cfgOpenAiKey };
}

test('C1 sidecar atomic rekey updates vault_credentials, shared tables, config.json, and .vault_key', () => {
  const prevMaster = process.env.KONOHA_MASTER_KEY;
  const prevDbPath = dbMod.DB_PATH;
  delete process.env.KONOHA_MASTER_KEY;
  const { tmpDir, dbPath, configPath, conn } = setupIsolatedEnv('konoha-rekey-sidecar-');
  try {
    const seeded = seedSharedSidecarSecrets(conn, dbPath, configPath);
    const newKey = crypto.randomBytes(32);

    const res = kernel.rekeyVaultCredentials(conn, seeded.oldKey, newKey, {
      mode: 'sidecar',
      dbPath,
      configPath
    });
    assert.equal(res.rekeyedCount, 1);
    assert.equal(res.sharedRekeyedCount, 3);
    assert.equal(res.configKeysRekeyedCount, 1);

    const keyFile = kernel.getKeyFilePath(dbPath);
    assert.equal(fs.readFileSync(keyFile, 'utf8').trim(), newKey.toString('hex'));
    assert.equal(fs.existsSync(`${keyFile}.bak`), false, 'Successful rekey must remove .vault_key.bak');
    assert.equal(fs.existsSync(`${configPath}.bak`), false, 'Successful rekey must remove config.json.bak');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
    }

    // All secrets decrypt with the new .vault_key and fail with the old key.
    dbMod.DB_PATH = dbPath;
    assert.equal(kernel.decryptVaultCredentialPayload(conn, 'sidecar-cred', { dbPath }).payload.apiKey, 'cred-secret-sidecar-000');
    assert.throws(() => kernel.decryptVaultCredentialPayload(conn, 'sidecar-cred', { key: seeded.oldKey }), /decryption failed/i);

    const bRow = conn.prepare('SELECT api_key FROM bridges WHERE name = ?').get('test-bridge') as { api_key: string };
    const wRow = conn.prepare('SELECT auth_token FROM webhooks WHERE id = ?').get('wh-1') as { auth_token: string };
    const tRow = conn.prepare('SELECT bot_token, webhook_secret FROM telegram_config WHERE id = 1').get() as {
      bot_token: string;
      webhook_secret: string;
    };
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { openai_api_key: string; ui_port: number };

    assert.equal(kernel.decryptSecret(bRow.api_key), seeded.bridgeSecret);
    assert.equal(kernel.decryptSecret(wRow.auth_token), seeded.webhookSecret);
    assert.equal(kernel.decryptSecret(tRow.bot_token), seeded.tgToken);
    assert.equal(kernel.decryptSecret(tRow.webhook_secret), seeded.tgWebhookSecret);
    assert.equal(kernel.decryptSecret(cfg.openai_api_key), seeded.cfgOpenAiKey);
    assert.equal(cfg.ui_port, 1404);
  } finally {
    conn.close();
    dbMod.DB_PATH = prevDbPath;
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    kernel.resetVaultKeyCache();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('C1 sidecar rekey rolls back SQLite, config.json, and keeps old .vault_key on forced failure', () => {
  const prevMaster = process.env.KONOHA_MASTER_KEY;
  const prevDbPath = dbMod.DB_PATH;
  delete process.env.KONOHA_MASTER_KEY;
  const { tmpDir, dbPath, configPath, conn } = setupIsolatedEnv('konoha-rekey-rollback-');
  try {
    const seeded = seedSharedSidecarSecrets(conn, dbPath, configPath);
    const badNewKey = crypto.randomBytes(32);

    assert.throws(
      () =>
        kernel.rekeyVaultCredentials(conn, seeded.oldKey, badNewKey, {
          mode: 'sidecar',
          dbPath,
          configPath,
          beforeCommit: () => {
            throw new Error('simulated pre-commit failure');
          }
        }),
      /simulated pre-commit failure/
    );

    const keyFile = kernel.getKeyFilePath(dbPath);
    assert.equal(fs.readFileSync(keyFile, 'utf8').trim(), seeded.oldKey.toString('hex'), 'Old .vault_key must remain intact');
    assert.equal(fs.existsSync(`${configPath}.bak`), false, 'Rollback must clean up config.json.bak');

    dbMod.DB_PATH = dbPath;
    kernel.resetVaultKeyCache();
    assert.equal(kernel.decryptVaultCredentialPayload(conn, 'sidecar-cred', { dbPath }).payload.apiKey, 'cred-secret-sidecar-000');
    const bRow = conn.prepare('SELECT api_key FROM bridges WHERE name = ?').get('test-bridge') as { api_key: string };
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { openai_api_key: string };
    assert.equal(kernel.decryptSecret(bRow.api_key), seeded.bridgeSecret);
    assert.equal(kernel.decryptSecret(cfg.openai_api_key), seeded.cfgOpenAiKey);
  } finally {
    conn.close();
    dbMod.DB_PATH = prevDbPath;
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    kernel.resetVaultKeyCache();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('C1 os_keychain and passphrase modes rekey ONLY vault_credentials and leave .vault_key and shared tables untouched', () => {
  const prevMaster = process.env.KONOHA_MASTER_KEY;
  const prevDbPath = dbMod.DB_PATH;
  delete process.env.KONOHA_MASTER_KEY;
  const { tmpDir, dbPath, configPath, conn } = setupIsolatedEnv('konoha-rekey-modes-');
  try {
    dbMod.DB_PATH = dbPath;
    kernel.resetVaultKeyCache();
    const sidecarKey = Buffer.from(kernel.getVaultKey(dbPath));
    conn.prepare('INSERT INTO bridges (name, port, provider, enabled, api_key) VALUES (?, ?, ?, ?, ?)').run(
      'shared-bridge',
      11451,
      'openai',
      1,
      kernel.encryptSecret('bridge-stays-on-sidecar')
    );
    fs.writeFileSync(configPath, JSON.stringify({ web_token: kernel.encryptSecret('cfg-stays-on-sidecar') }), { mode: 0o600 });

    // os_keychain rekey
    let storedKcKey = crypto.randomBytes(32);
    const fakeAdapter = {
      isAvailable: () => true,
      readMasterKey: () => Buffer.from(storedKcKey),
      writeMasterKey: (k: Buffer) => { storedKcKey = Buffer.from(k); }
    };
    kernel.createVaultCredential(conn, { name: 'kc-cred', kind: 'token', payload: { token: 'kc-secret-1' } }, { key: storedKcKey, dbPath });
    const nextKcKey = crypto.randomBytes(32);
    const kcRes = kernel.rekeyVaultCredentials(conn, storedKcKey, nextKcKey, {
      mode: 'os_keychain',
      dbPath,
      configPath,
      keychainAdapter: fakeAdapter
    });
    assert.equal(kcRes.rekeyedCount, 1);
    assert.equal(kcRes.sharedRekeyedCount, 0);
    assert.equal(storedKcKey.toString('hex'), nextKcKey.toString('hex'));
    assert.equal(fs.readFileSync(kernel.getKeyFilePath(dbPath), 'utf8').trim(), sidecarKey.toString('hex'));

    // passphrase rekey (and rollback on failure)
    const passDir = path.join(tmpDir, 'pass-vault');
    fs.mkdirSync(passDir, { recursive: true });
    const passDb = path.join(passDir, 'konoha.db');
    const passConn = dbMod.getConnection(passDb, false);
    dbMod.setupSchema(passConn);
    dbMod.DB_PATH = passDb;
    kernel.resetVaultKeyCache();
    const passSidecarKey = Buffer.from(kernel.getVaultKey(passDb));
    passConn.prepare('INSERT INTO bridges (name, port, provider, enabled, api_key) VALUES (?, ?, ?, ?, ?)').run(
      'pass-bridge',
      11452,
      'openai',
      1,
      kernel.encryptSecret('bridge-pass-mode')
    );

    kernel.initializePassphraseMode('initial-pass-2026', { dbPath: passDb, ttlMs: 60_000 });
    const oldPassKey = kernel.resolveVaultMasterKey({ dbPath: passDb });
    kernel.createVaultCredential(passConn, { name: 'pass-cred', kind: 'secret', payload: { value: 'pass-secret-val' } }, { dbPath: passDb });

    assert.throws(
      () =>
        kernel.rekeyVaultCredentials(passConn, oldPassKey, null, {
          mode: 'passphrase',
          newPassphrase: 'should-rollback-pass',
          dbPath: passDb,
          beforeCommit: () => {
            throw new Error('forced passphrase rekey failure');
          }
        }),
      /forced passphrase rekey failure/
    );
    kernel.lockVault({ dbPath: passDb });
    assert.doesNotThrow(() => kernel.unlockVaultWithPassphrase('initial-pass-2026', { dbPath: passDb }));

    const passRes = kernel.rekeyVaultCredentials(passConn, oldPassKey, null, {
      mode: 'passphrase',
      newPassphrase: 'rotated-pass-2026',
      dbPath: passDb,
      ttlMs: 60_000
    });
    assert.equal(passRes.rekeyedCount, 1);
    assert.equal(passRes.sharedRekeyedCount, 0);
    assert.equal(
      kernel.decryptVaultCredentialPayload(passConn, 'pass-cred', { dbPath: passDb }).payload.value,
      'pass-secret-val'
    );
    kernel.lockVault({ dbPath: passDb });
    assert.throws(() => kernel.unlockVaultWithPassphrase('initial-pass-2026', { dbPath: passDb }), /VAULT_INVALID_PASSPHRASE/);
    assert.doesNotThrow(() => kernel.unlockVaultWithPassphrase('rotated-pass-2026', { dbPath: passDb }));
    assert.equal(fs.readFileSync(kernel.getKeyFilePath(passDb), 'utf8').trim(), passSidecarKey.toString('hex'));
    const passBridge = passConn.prepare('SELECT api_key FROM bridges WHERE name = ?').get('pass-bridge') as { api_key: string };
    assert.equal(kernel.decryptSecret(passBridge.api_key), 'bridge-pass-mode');
    passConn.close();
  } finally {
    kernel.resetVaultKeyProviderState();
    conn.close();
    dbMod.DB_PATH = prevDbPath;
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    kernel.resetVaultKeyCache();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});

test('C1 refuses rekey when KONOHA_MASTER_KEY is set and H4 refuses duplicate/non-empty passphrase init (kernel + HTTP 409 + rate limit + CLI)', async () => {
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  const prevKonohaHome = process.env.KONOHA_HOME;
  const prevDbEnv = process.env.KONOHA_DB_PATH;
  const prevAuthFile = process.env.KONOHA_AUTH_FILE;
  const prevMaster = process.env.KONOHA_MASTER_KEY;
  const prevDbPath = dbMod.DB_PATH;

  const { tmpDir, konohaDir, dbPath, authFile, conn } = setupIsolatedEnv('konoha-h4-gate-');
  try {
    process.env.HOME = tmpDir;
    process.env.USERPROFILE = tmpDir;
    process.env.KONOHA_HOME = konohaDir;
    process.env.KONOHA_DB_PATH = dbPath;
    process.env.KONOHA_AUTH_FILE = authFile;
    dbMod.DB_PATH = dbPath;
    delete process.env.KONOHA_MASTER_KEY;
    kernel.resetVaultKeyCache();
    kernel.resetVaultKeyProviderState();

    // C1: Refuse rekey when KONOHA_MASTER_KEY is set (kernel + CLI)
    process.env.KONOHA_MASTER_KEY = 'env-master-owns-key';
    const kOld = crypto.randomBytes(32);
    const kNew = crypto.randomBytes(32);
    assert.throws(
      () => kernel.rekeyVaultCredentials(conn, kOld, kNew, { mode: 'sidecar', dbPath }),
      /VAULT_REKEY_FORBIDDEN/
    );
    const cliRekeyBlocked = spawnSync(process.execPath, [CLI_ENTRY, 'vault', 'rekey'], {
      cwd: tmpDir,
      env: { ...process.env, HOME: tmpDir, USERPROFILE: tmpDir, KONOHA_HOME: konohaDir, KONOHA_DB_PATH: dbPath, KONOHA_MASTER_KEY: 'env-master-owns-key' },
      encoding: 'utf8',
      timeout: 15_000
    });
    assert.notEqual(cliRekeyBlocked.status, 0);
    assert.match(cliRekeyBlocked.stderr + cliRekeyBlocked.stdout, /VAULT_REKEY_FORBIDDEN|KONOHA_MASTER_KEY/);

    // H4: Second initializePassphraseMode() is refused
    delete process.env.KONOHA_MASTER_KEY;
    kernel.resetVaultKeyCache();
    kernel.initializePassphraseMode('first-passphrase-2026', { dbPath, ttlMs: 60_000 });
    assert.throws(
      () => kernel.initializePassphraseMode('second-passphrase-2026', { dbPath }),
      /VAULT_ALREADY_INITIALIZED/
    );

    // H4: Web API POST /api/v1/vault/unlock with initialize:true returns 409 and counts toward 429 rate limit
    const { auth: webAuth } = kernel;
    const { vaultController } = adapters.http.web.controllers;
    vaultController.resetVaultUnlockRateLimit();
    const server = adapters.http.webServer.createWebServer({ port: 4109, host: '127.0.0.1' });
    const boot = webAuth.authenticate('konohagakure', '127.0.0.1');
    assert.equal(boot.success, true);
    webAuth.updatePassword(boot.sessionId, 'konohagakure', 'StrongHumanVaultPass!2026');
    const login = webAuth.authenticate('StrongHumanVaultPass!2026', '127.0.0.1');
    const csrfReq = createMockReq('GET', '/api/v1/csrf', null, { host: '127.0.0.1:4109' });
    const csrfRes = createMockRes();
    await adapters.http.webServer.handleWebServerRequest(csrfReq, csrfRes, server.ctx);
    const csrfToken = String(JSON.parse(Buffer.concat(csrfRes.chunks).toString('utf8')).token || '');

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const body = JSON.stringify({ passphrase: 'overwrite-attempt', initialize: true });
      const req = createMockReq('POST', '/api/v1/vault/unlock', body, {
        host: '127.0.0.1:4109',
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
        cookie: `konoha_session=${encodeURIComponent(login.sessionId)}`,
        'x-konoha-web-token': csrfToken
      });
      const res = createMockRes();
      await adapters.http.webServer.handleWebServerRequest(req, res, server.ctx);
      assert.equal(res.statusCode, 409, `Duplicate initialize attempt ${attempt} must return 409`);
    }
    const body5 = JSON.stringify({ passphrase: 'overwrite-attempt-5', initialize: true });
    const req5 = createMockReq('POST', '/api/v1/vault/unlock', body5, {
      host: '127.0.0.1:4109',
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(body5)),
      cookie: `konoha_session=${encodeURIComponent(login.sessionId)}`,
      'x-konoha-web-token': csrfToken
    });
    const res5 = createMockRes();
    await adapters.http.webServer.handleWebServerRequest(req5, res5, server.ctx);
    assert.equal(res5.statusCode, 429, '5th failed initialize:true attempt must hit 429 rate limit');

    // H4: Switching into passphrase mode while vault_credentials has rows is refused (kernel + HTTP 409)
    const switchDir = path.join(tmpDir, 'switch-refusal');
    const switchKonohaDir = path.join(switchDir, '.konoha');
    fs.mkdirSync(switchKonohaDir, { recursive: true });
    const switchDb = path.join(switchKonohaDir, 'konoha.db');
    const switchConn = dbMod.getConnection(switchDb, false);
    dbMod.setupSchema(switchConn);
    dbMod.DB_PATH = switchDb;
    kernel.resetVaultKeyCache();
    kernel.createVaultCredential(
      switchConn,
      { name: 'existing-cred', kind: 'token', payload: { token: 'stay-safe' } },
      { dbPath: switchDb }
    );
    switchConn.close();

    assert.throws(
      () => kernel.initializePassphraseMode('switch-pass-2026', { dbPath: switchDb }),
      /VAULT_MODE_SWITCH_REQUIRES_REKEY/
    );
    dbMod.DB_PATH = switchDb;
    process.env.KONOHA_DB_PATH = switchDb;
    vaultController.resetVaultUnlockRateLimit();
    const switchBody = JSON.stringify({ passphrase: 'switch-pass-2026', initialize: true });
    const switchReq = createMockReq('POST', '/api/v1/vault/unlock', switchBody, {
      host: '127.0.0.1:4109',
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(switchBody)),
      cookie: `konoha_session=${encodeURIComponent(login.sessionId)}`,
      'x-konoha-web-token': csrfToken
    });
    const switchRes = createMockRes();
    await adapters.http.webServer.handleWebServerRequest(switchReq, switchRes, server.ctx);
    assert.equal(switchRes.statusCode, 409);
    assert.match(String((switchRes.jsonData() as { error?: string }).error || ''), /VAULT_MODE_SWITCH_REQUIRES_REKEY/);
  } finally {
    kernel.resetVaultKeyProviderState();
    conn.close();
    dbMod.DB_PATH = prevDbPath;
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevProfile;
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME; else process.env.KONOHA_HOME = prevKonohaHome;
    if (prevDbEnv === undefined) delete process.env.KONOHA_DB_PATH; else process.env.KONOHA_DB_PATH = prevDbEnv;
    if (prevAuthFile === undefined) delete process.env.KONOHA_AUTH_FILE; else process.env.KONOHA_AUTH_FILE = prevAuthFile;
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY; else process.env.KONOHA_MASTER_KEY = prevMaster;
    kernel.resetVaultKeyCache();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
});
