#!/usr/bin/env node
require('./helpers/isolate_db.ts');
'use strict';

/**
 * tests/test_migrate_db_recovery.ts
 *
 * Verifies SQLITE_NOTADB recovery and fail-closed diagnostics across:
 * 1. _migrateLegacySkillsDb skipping corrupt legacy skills.db cleanly
 * 2. runTransactionalDatabaseMigration & migrate.setupDb auto-recovering from verified backup
 * 3. Corrupt konoha.db without backup failing closed early (never deleting konoha.db or .vault_*)
 * 4. `konoha migrate` CLI exiting 1 before embedding progress bar with clear recovery hint
 * 5. doctor_services.checkDatabaseAndMigrations never reporting 'HEALTHY' on corrupt DB
 */

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT, 'dist', 'bin', 'cli.js');

function createHealthyKonohaDb(dbPath: string): void {
  const db = require('../dist/src/db');
  const conn = db.getConnection(dbPath, false);
  db.setupSchema(conn);
  conn.close();
}

function testLegacyCorruptSkillsDbSkipped(): void {
  console.log('\n=== 1. Corrupt Legacy skills.db Is Skipped Cleanly ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-legacy-corrupt-'));
  try {
    const legacySkills = path.join(tmpDir, 'skills.db');
    const targetKonoha = path.join(tmpDir, 'konoha.db');
    fs.writeFileSync(legacySkills, 'not-a-sqlite-database-corrupt-bytes', 'utf8');

    const db = require('../dist/src/db');
    const conn = db.getConnection(targetKonoha, false);
    db.setupSchema(conn);
    const ver = conn.prepare('PRAGMA user_version').get();
    conn.close();
    assert.ok(Number(ver.user_version) > 0, 'New konoha.db must initialize cleanly when legacy skills.db is corrupt');
    assert.ok(fs.existsSync(legacySkills), 'Corrupt legacy skills.db must not be deleted');
    console.log('  PASS corrupt legacy skills.db skipped without poisoning konoha.db');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

async function testAutoRecoveryWithVerifiedBackup(): Promise<void> {
  console.log('\n=== 2. Corrupt konoha.db Auto-Recovers From Verified Backup ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-recover-backup-'));
  const konohaRoot = path.join(tmpRoot, '.konoha');
  const dbPath = path.join(konohaRoot, 'konoha.db');
  const backupDir = path.join(konohaRoot, 'backups');
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    createHealthyKonohaDb(dbPath);
    const db = require('../dist/src/db');
    const backupFile = path.join(backupDir, 'konoha_backup_verified.db');
    db.backupDatabase(backupFile, dbPath, true);

    // Corrupt konoha.db completely (non-SQLite bytes)
    fs.writeFileSync(dbPath, 'CORRUPT_HEADER_NOT_SQLITE_FORMAT_3', 'utf8');

    const { runTransactionalDatabaseMigration } = require('../dist/bin/lib/install_lifecycle.js');
    const mig = runTransactionalDatabaseMigration({ konohaRoot });
    assert.strictEqual(mig.ok, true, `Expected auto-recovery to succeed, got: ${JSON.stringify(mig)}`);
    assert.strictEqual(mig.recovered, true, 'Must signal recovered=true');
    assert.match(String(mig.recoveryNotice || ''), /Recovered corrupted database from verified backup/);

    const { dbRecovery } = require('@konoha/kernel');
    assert.strictEqual(dbRecovery.checkIntegrity(dbPath).ok, true, 'Recovered DB must pass PRAGMA integrity_check');

    // Also verify migrate.setupDb auto-recovers directly
    fs.writeFileSync(dbPath, 'CORRUPT_AGAIN_12345', 'utf8');
    const migrateMod = require('../dist/src/migrate.js');
    const setupConn = migrateMod.setupDb(dbPath);
    setupConn.close();
    assert.strictEqual(dbRecovery.checkIntegrity(dbPath).ok, true, 'setupDb must auto-recover corrupt DB from verified backup');
    console.log('  PASS transactional migration and setupDb auto-recovered corrupt DB from backup');
  } finally {
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
}

async function testCorruptDbWithoutBackupFailsClosedAndPreservesVault(): Promise<void> {
  console.log('\n=== 3. Corrupt konoha.db Without Backup Fails Closed & Preserves Files ===');
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-corrupt-nobackup-'));
  const konohaRoot = path.join(tmpHome, '.konoha');
  const dbPath = path.join(konohaRoot, 'konoha.db');
  const vaultKeySidecar = path.join(konohaRoot, '.vault_key');
  try {
    fs.mkdirSync(konohaRoot, { recursive: true });
    const corruptPayload = 'NOT_A_SQLITE_DB_PLAINTEXT_GARBAGE_BYTES';
    fs.writeFileSync(dbPath, corruptPayload, 'utf8');
    fs.writeFileSync(vaultKeySidecar, 'precious-vault-key-material', 'utf8');

    const { runTransactionalDatabaseMigration } = require('../dist/bin/lib/install_lifecycle.js');
    const mig = runTransactionalDatabaseMigration({ konohaRoot });
    assert.strictEqual(mig.ok, false);
    assert.strictEqual(mig.code, 'SQLITE_NOTADB');
    assert.strictEqual(mig.dbPath, dbPath);
    assert.match(String(mig.recoveryHint || ''), /\.vault_\*/);
    assert.match(String(mig.recoveryHint || ''), /konoha db restore/);
    assert.strictEqual(fs.readFileSync(dbPath, 'utf8'), corruptPayload, 'Corrupt konoha.db must never be deleted');
    assert.strictEqual(fs.readFileSync(vaultKeySidecar, 'utf8'), 'precious-vault-key-material', '.vault_* must be preserved');

    // migrate.runMigration must return structured SQLITE_NOTADB error without deleting DB
    const migrateMod = require('../dist/src/migrate.js');
    const migRun = await migrateMod.runMigration({
      dbPath,
      skillsDir: path.join(ROOT, 'src', 'templates', 'skills'),
      skipEmbeddings: true
    });
    assert.strictEqual(migRun.ok, false);
    assert.strictEqual(migRun.code, 'SQLITE_NOTADB');
    assert.ok(fs.existsSync(dbPath), 'runMigration must preserve corrupt konoha.db');

    // CLI `konoha migrate` must fail early (exit 1) BEFORE starting Embeddings progress bar
    const cliRes = spawnSync(process.execPath, [CLI_PATH, 'migrate', '--skip-embeddings'], {
      cwd: tmpHome,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        HOME: tmpHome,
        USERPROFILE: tmpHome,
        KONOHA_HOME: konohaRoot,
        KONOHA_DB_PATH: dbPath,
        KONOHA_SEMANTIC_SEARCH: '0',
        KONOHA_NON_INTERACTIVE: '1'
      }
    });
    assert.strictEqual(cliRes.status, 1, `konoha migrate on corrupt DB must exit 1, got ${cliRes.status}\nOUT:${cliRes.stdout}\nERR:${cliRes.stderr}`);
    const combined = `${cliRes.stdout || ''}\n${cliRes.stderr || ''}`;
    assert.match(combined, /corrupted|not a valid SQLite/i);
    assert.match(combined, /\.vault_\*/);
    assert.doesNotMatch(combined, /Embeddings\s+\[/, 'Must fail before starting Embeddings progress bar');
    assert.strictEqual(fs.readFileSync(dbPath, 'utf8'), corruptPayload, 'CLI migrate must preserve corrupt konoha.db');
    assert.strictEqual(fs.readFileSync(vaultKeySidecar, 'utf8'), 'precious-vault-key-material');
    console.log('  PASS corrupt DB without backup failed closed early and preserved DB + .vault_*');
  } finally {
    rmSyncWithRetry(tmpHome, { recursive: true, force: true });
  }
}

async function testDoctorDatabaseCheckBehavior(): Promise<void> {
  console.log('\n=== 4. Doctor Never Reports HEALTHY On Corrupt DB ===');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-doctor-corrupt-'));
  const konohaRoot = path.join(tmpRoot, '.konoha');
  const dbPath = path.join(konohaRoot, 'konoha.db');
  const prevEnv = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    KONOHA_HOME: process.env.KONOHA_HOME,
    KONOHA_DB_PATH: process.env.KONOHA_DB_PATH
  };

  try {
    fs.mkdirSync(konohaRoot, { recursive: true });
    process.env.HOME = tmpRoot;
    process.env.USERPROFILE = tmpRoot;
    process.env.KONOHA_HOME = konohaRoot;
    process.env.KONOHA_DB_PATH = dbPath;

    // Clear require cache for paths / doctor_services so DB_PATH picks up tmpRoot
    for (const k of Object.keys(require.cache)) {
      if (k.includes(`${path.sep}dist${path.sep}bin${path.sep}`)) delete require.cache[k];
    }
    const { checkDatabaseAndMigrations } = require('../dist/bin/commands/doctor_services.js');

    // Case A: Corrupt DB with NO backup -> FAILED + markError, never HEALTHY
    fs.writeFileSync(dbPath, 'BAD_DB_BYTES', 'utf8');
    const recordsA: Array<{ component: string; status: string; details: string }> = [];
    let errorsA = 0;
    let repairsA = 0;
    await checkDatabaseAndMigrations({
      record: (component: string, status: string, details: string) => recordsA.push({ component, status, details }),
      markError: () => { errorsA += 1; },
      incrementRepairs: () => { repairsA += 1; }
    });
    const rowA = recordsA.find((r) => r.component === 'Database File (konoha.db)');
    if (!rowA) throw new Error('Doctor must record Database File (konoha.db)');
    assert.strictEqual(rowA.status, 'FAILED', `Corrupt DB must be FAILED, got ${rowA.status}: ${rowA.details}`);
    assert.strictEqual(errorsA, 1, 'Doctor must call markError() on unrecoverable corrupt DB');
    assert.strictEqual(repairsA, 0);
    assert.match(rowA.details, /konoha db restore/);

    // Case B: Corrupt DB WITH verified backup -> REPAIRED + incrementRepairs
    const backupDir = path.join(konohaRoot, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const seedPath = path.join(tmpRoot, 'seed.db');
    createHealthyKonohaDb(seedPath);
    const db = require('../dist/src/db');
    db.backupDatabase(path.join(backupDir, 'konoha_backup_doc.db'), seedPath, true);
    fs.writeFileSync(dbPath, 'BAD_DB_BYTES_WITH_BACKUP', 'utf8');

    const recordsB: Array<{ component: string; status: string; details: string }> = [];
    let errorsB = 0;
    let repairsB = 0;
    await checkDatabaseAndMigrations({
      record: (component: string, status: string, details: string) => recordsB.push({ component, status, details }),
      markError: () => { errorsB += 1; },
      incrementRepairs: () => { repairsB += 1; }
    });
    const rowB = recordsB.find((r) => r.component === 'Database File (konoha.db)');
    if (!rowB) throw new Error('Doctor must record Database File (konoha.db)');
    assert.strictEqual(rowB.status, 'REPAIRED', `Recovered DB must be REPAIRED, got ${rowB.status}: ${rowB.details}`);
    assert.strictEqual(errorsB, 0);
    assert.strictEqual(repairsB, 1);
    console.log('  PASS doctor_services recorded FAILED without backup and REPAIRED with verified backup');
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const k of Object.keys(require.cache)) {
      if (k.includes(`${path.sep}dist${path.sep}bin${path.sep}`)) delete require.cache[k];
    }
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
}

async function run(): Promise<void> {
  console.log('Running test_migrate_db_recovery...');
  testLegacyCorruptSkillsDbSkipped();
  await testAutoRecoveryWithVerifiedBackup();
  await testCorruptDbWithoutBackupFailsClosedAndPreservesVault();
  await testDoctorDatabaseCheckBehavior();
  console.log('\nAll test_migrate_db_recovery checks passed!');
}

run().catch((err) => {
  console.error('test_migrate_db_recovery failed:', err);
  process.exit(1);
});
