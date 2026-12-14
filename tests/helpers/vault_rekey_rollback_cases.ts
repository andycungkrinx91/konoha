'use strict';

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const crypto: typeof import('node:crypto') = require('node:crypto');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const { rmSyncWithRetry } = require('./fs_cleanup.ts');

export interface RekeyRollbackCaseDeps {
  setupIsolatedEnv: (prefix: string) => {
    tmpDir: string;
    konohaDir: string;
    dbPath: string;
    configPath: string;
    conn: {
      exec(sql: string): unknown;
      prepare(sql: string): { get(...params: unknown[]): unknown };
      close(): void;
      inTransaction?: boolean;
      isTransaction?: boolean;
    };
  };
  kernel: Record<string, any>;
  dbMod: { DB_PATH: string; getConnection(p: string, vec?: boolean): any; setupSchema(c: unknown): void };
}

function runVaultRekeyRollbackAndHygieneCases(deps: RekeyRollbackCaseDeps): void {
  const { setupIsolatedEnv, kernel, dbMod } = deps;
  const prevMaster = process.env.KONOHA_MASTER_KEY;
  const prevDbPath = dbMod.DB_PATH;
  delete process.env.KONOHA_MASTER_KEY;
  const { tmpDir, dbPath, configPath, conn } = setupIsolatedEnv('konoha-rekey-akatsuki-');
  try {
    kernel.resetSwallowed();
    dbMod.DB_PATH = dbPath;
    kernel.resetVaultKeyCache();
    const oldSidecarKey = Buffer.from(kernel.getVaultKey(dbPath));
    kernel.createVaultCredential(
      conn,
      { name: 'tx-guard-cred', kind: 'api_key', payload: { apiKey: 'tx-guard-secret-val' } },
      { key: oldSidecarKey, dbPath }
    );

    // Outer SQLite transaction guard (real BEGIN + mocked isTransaction:true) fails closed before any write.
    const nextKey = crypto.randomBytes(32);
    conn.exec('BEGIN');
    try {
      assert.throws(
        () => kernel.rekeyVaultCredentials(conn, oldSidecarKey, nextKey, { mode: 'sidecar', dbPath, configPath }),
        /VAULT_REKEY_FORBIDDEN/
      );
    } finally {
      conn.exec('ROLLBACK');
    }
    const mockedTxConn = Object.assign(Object.create(conn), { isTransaction: true });
    assert.throws(
      () => kernel.rekeyVaultCredentials(mockedTxConn, oldSidecarKey, nextKey, { mode: 'sidecar', dbPath, configPath }),
      /VAULT_REKEY_FORBIDDEN/
    );
    assert.equal(kernel.decryptVaultCredentialPayload(conn, 'tx-guard-cred', { dbPath }).payload.apiKey, 'tx-guard-secret-val');

    // Sidecar: RELEASE fails AND restoreFileSnapshot fails (keyFile swapped with non-empty dir) -> VAULT_REKEY_ROLLBACK_FAILED + { cause } + fatal swallow.
    const keyFile = kernel.getKeyFilePath(dbPath);
    const origExec = conn.exec.bind(conn);
    let failSidecarRelease = true;
    const wrappedSidecar = Object.assign(Object.create(conn), {
      exec(sql: string) {
        if (sql === 'RELEASE konoha_vault_tx' && failSidecarRelease) {
          failSidecarRelease = false;
          fs.rmSync(keyFile, { force: true });
          fs.mkdirSync(keyFile);
          fs.writeFileSync(path.join(keyFile, 'lock'), '1', 'utf8');
          throw new Error('simulated sidecar release boom');
        }
        return origExec(sql);
      }
    });
    assert.throws(
      () => kernel.rekeyVaultCredentials(wrappedSidecar, oldSidecarKey, nextKey, { mode: 'sidecar', dbPath, configPath }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /VAULT_REKEY_ROLLBACK_FAILED/);
        assert.match(err.message, /vault_store#rekey_restore_key/);
        assert.ok(err.cause instanceof Error);
        assert.match(err.cause.message, /simulated sidecar release boom/);
        return true;
      }
    );
    assert.equal(kernel.hasFatalSwallowed(), true);
    assert.equal(kernel.decryptVaultCredentialPayload(conn, 'tx-guard-cred', { key: oldSidecarKey }).payload.apiKey, 'tx-guard-secret-val');
    kernel.resetSwallowed();

    // Passphrase: RELEASE fails AND verifier restore fails -> VAULT_REKEY_ROLLBACK_FAILED + { cause } + fatal swallow.
    const passDir = path.join(tmpDir, 'pass-rb-fail');
    fs.mkdirSync(passDir, { recursive: true });
    const passDb = path.join(passDir, 'konoha.db');
    const passConn = dbMod.getConnection(passDb, false);
    dbMod.setupSchema(passConn);
    kernel.initializePassphraseMode('old-pass-akatsuki-2026', { dbPath: passDb, ttlMs: 60_000 });
    const oldPassKey = kernel.resolveVaultMasterKey({ dbPath: passDb });
    const verifierPath = kernel.getPassphraseVerifierPath(passDb);
    const passOrigExec = passConn.exec.bind(passConn);
    let failPassRelease = true;
    const wrappedPass = Object.assign(Object.create(passConn), {
      exec(sql: string) {
        if (sql === 'RELEASE konoha_vault_tx' && failPassRelease) {
          failPassRelease = false;
          fs.rmSync(verifierPath, { force: true });
          fs.mkdirSync(verifierPath);
          fs.writeFileSync(path.join(verifierPath, 'lock'), '1', 'utf8');
          throw new Error('simulated passphrase release boom');
        }
        return passOrigExec(sql);
      }
    });
    assert.throws(
      () => kernel.rekeyVaultCredentials(wrappedPass, oldPassKey, null, { mode: 'passphrase', newPassphrase: 'new-pass-boom-2026', dbPath: passDb }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /VAULT_REKEY_ROLLBACK_FAILED/);
        assert.match(err.message, /vault_store#rekey_restore_verifier/);
        assert.ok(err.cause instanceof Error && /simulated passphrase release boom/.test(err.cause.message));
        return true;
      }
    );
    assert.equal(kernel.hasFatalSwallowed(), true);
    passConn.close();
    kernel.resetSwallowed();

    // os_keychain: buffer zeroing (readMasterKey + forward writeMasterKey + rollback writeMasterKey) + dangling symlink mode cleanup.
    const kcDir = path.join(tmpDir, 'kc-zero-dangling');
    fs.mkdirSync(kcDir, { recursive: true });
    const kcDb = path.join(kcDir, 'konoha.db');
    const kcConn = dbMod.getConnection(kcDb, false);
    dbMod.setupSchema(kcConn);
    let storedKc = crypto.randomBytes(32);
    const initialKcHex = storedKc.toString('hex');
    kernel.createVaultCredential(kcConn, { name: 'kc-zero-cred', kind: 'token', payload: { token: 'kc-zero-tok' } }, { key: storedKc, dbPath: kcDb });
    const kcModePath = path.join(kcDir, '.vault_key_mode.json');
    const capturedBuffers: Buffer[] = [];
    const kcOrigExec = kcConn.exec.bind(kcConn);
    let failKcRelease = true;
    const wrappedKc = Object.assign(Object.create(kcConn), {
      exec(sql: string) {
        if (sql === 'RELEASE konoha_vault_tx' && failKcRelease) {
          failKcRelease = false;
          fs.rmSync(kcModePath, { force: true });
          fs.symlinkSync(path.join(kcDir, 'dangling-target'), kcModePath);
          throw new Error('simulated kc release boom');
        }
        return kcOrigExec(sql);
      }
    });
    const nextKc = crypto.randomBytes(32);
    assert.throws(
      () =>
        kernel.rekeyVaultCredentials(wrappedKc, storedKc, nextKc, {
          mode: 'os_keychain',
          dbPath: kcDb,
          keychainAdapter: {
            isAvailable: () => true,
            readMasterKey: () => {
              const b = Buffer.from(storedKc);
              capturedBuffers.push(b);
              return b;
            },
            writeMasterKey: (k: Buffer) => {
              capturedBuffers.push(k);
              storedKc = Buffer.from(k);
            }
          }
        }),
      /simulated kc release boom/
    );
    assert.equal(storedKc.toString('hex'), initialKcHex);
    assert.equal(fs.lstatSync(kcModePath, { throwIfNoEntry: false }), undefined, 'Dangling symlink created before RELEASE failure must be removed');
    assert.equal(capturedBuffers.length, 3, 'Expected readMasterKey + forward write + rollback write buffers');
    for (const buf of capturedBuffers) {
      assert.equal(buf.every((b) => b === 0), true, 'All os_keychain master key buffers must be zeroed in finally');
    }

    // os_keychain: priorKeychainKey === null AND adapter lacks deleteMasterKey -> VAULT_REKEY_ROLLBACK_FAILED + fatal swallow.
    const kcNoDelExec = kcConn.exec.bind(kcConn);
    let failNoDelRelease = true;
    const wrappedKcNoDel = Object.assign(Object.create(kcConn), {
      exec(sql: string) {
        if (sql === 'RELEASE konoha_vault_tx' && failNoDelRelease) {
          failNoDelRelease = false;
          throw new Error('simulated kc no-delete release boom');
        }
        return kcNoDelExec(sql);
      }
    });
    assert.throws(
      () =>
        kernel.rekeyVaultCredentials(wrappedKcNoDel, storedKc, nextKc, {
          mode: 'os_keychain',
          dbPath: kcDb,
          keychainAdapter: {
            isAvailable: () => true,
            readMasterKey: () => null,
            writeMasterKey: (k: Buffer) => {
              capturedBuffers.push(k);
            }
          }
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /VAULT_REKEY_ROLLBACK_FAILED/);
        assert.match(err.message, /deleteMasterKey/);
        assert.ok(err.cause instanceof Error && /simulated kc no-delete release boom/.test(err.cause.message));
        return true;
      }
    );
    assert.equal(kernel.hasFatalSwallowed(), true);
    assert.equal(capturedBuffers[3].every((b) => b === 0), true);
    kcConn.close();
  } finally {
    kernel.resetSwallowed();
    kernel.resetVaultKeyProviderState();
    conn.close();
    dbMod.DB_PATH = prevDbPath;
    if (prevMaster === undefined) delete process.env.KONOHA_MASTER_KEY;
    else process.env.KONOHA_MASTER_KEY = prevMaster;
    kernel.resetVaultKeyCache();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

module.exports = { runVaultRekeyRollbackAndHygieneCases };
