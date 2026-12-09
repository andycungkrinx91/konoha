'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Database = require('@konoha/kernel').SqliteDatabase;
const personaMemory = require('@konoha/domain').personaMemory;
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_tx_test_'));
const dbPath = path.join(tmpDir, 'test_tx.db');

async function main() {
try {
  // Test 1: deleteProject atomicity
  {
    const pPath = '/path/to/proj1';
    const pHash = personaMemory.saveOrUpdateProject(pPath, 'summary1', null, dbPath);
    personaMemory.saveMemory({ agentName: 'kage', content: 'Rule 1', projectHash: pHash, projectPath: pPath, dbPath });

    // Attach trigger to simulate failure in second statement
    const conn = new Database(dbPath);
    conn.exec(`
      CREATE TRIGGER fail_mem_delete BEFORE DELETE ON persona_memories
      BEGIN
        SELECT RAISE(ABORT, 'injected_failure_delete_project');
      END;
    `);
    conn.close();

    // Invoking deleteProject should fail atomically and rollback projects deletion
    assert.throws(() => {
      personaMemory.deleteProject(pHash, true, dbPath);
    }, /injected_failure_delete_project/);

    const verifyConn = new Database(dbPath);
    const pRow = verifyConn.prepare("SELECT count(*) as c FROM projects WHERE project_hash = ?").get(pHash);
    assert.strictEqual(pRow.c, 1, 'Project must NOT be deleted if associated memories deletion fails (atomicity rollback)');

    // Clean up trigger
    verifyConn.exec("DROP TRIGGER fail_mem_delete");
    verifyConn.close();

    // Now regular deletion succeeds
    const delRes = personaMemory.deleteProject(pHash, true, dbPath);
    assert.strictEqual(delRes, true);
    const verifyConn2 = new Database(dbPath);
    assert.strictEqual(verifyConn2.prepare("SELECT count(*) as c FROM projects WHERE project_hash = ?").get(pHash).c, 0);
    assert.strictEqual(verifyConn2.prepare("SELECT count(*) as c FROM persona_memories WHERE project_hash = ?").get(pHash).c, 0);
    verifyConn2.close();
  }

  // Test 2: pruneAllProjects atomicity
  {
    const pPath = '/path/to/prune1';
    const pHash = personaMemory.saveOrUpdateProject(pPath, 'summary2', null, dbPath);
    personaMemory.saveMemory({ agentName: 'anbu', content: 'Rule 2', projectHash: pHash, projectPath: pPath, dbPath });

    const conn = new Database(dbPath);
    conn.exec(`
      CREATE TRIGGER fail_prune_all BEFORE DELETE ON persona_memories
      BEGIN
        SELECT RAISE(ABORT, 'injected_failure_prune_all');
      END;
    `);
    conn.close();

    assert.throws(() => {
      personaMemory.pruneAllProjects({}, dbPath);
    }, /injected_failure_prune_all/);

    const verifyConn = new Database(dbPath);
    assert.strictEqual(verifyConn.prepare("SELECT count(*) as c FROM projects WHERE project_hash = ?").get(pHash).c, 1, 'Projects must not be deleted if memories deletion fails');
    verifyConn.exec("DROP TRIGGER fail_prune_all");
    verifyConn.close();

    const pruneRes = personaMemory.pruneAllProjects({}, dbPath);
    assert.ok(pruneRes.deleted >= 1);
  }

  // Test 3: pruneProjectMemories atomicity
  {
    const pPath = '/path/to/pm1';
    const pHash = personaMemory.saveOrUpdateProject(pPath, 'summary info', null, dbPath);
    personaMemory.saveMemory({ agentName: 'jonin', content: 'Rule 3', projectHash: pHash, projectPath: pPath, dbPath });

    // Trigger on projects UPDATE to fail
    const conn = new Database(dbPath);
    conn.exec(`
      CREATE TRIGGER fail_invariants BEFORE UPDATE OF context_summary ON projects
      BEGIN
        SELECT RAISE(ABORT, 'injected_failure_invariants');
      END;
    `);
    conn.close();

    assert.throws(() => {
      personaMemory.pruneProjectMemories(pHash, { clearInvariants: true }, dbPath);
    }, /injected_failure_invariants/);

    const verifyConn = new Database(dbPath);
    assert.strictEqual(verifyConn.prepare("SELECT count(*) as c FROM persona_memories WHERE project_hash = ?").get(pHash).c, 1, 'Memories must not be deleted if clearInvariants fails');
    verifyConn.exec("DROP TRIGGER fail_invariants");
    verifyConn.close();

    const pmRes = personaMemory.pruneProjectMemories(pHash, { clearInvariants: true }, dbPath);
    assert.strictEqual(pmRes.deleted, 1);
    assert.strictEqual(pmRes.invariants_cleared, true);
  }

  // Test 4: Pooled SQLite connection reuse, inode swap invalidation, leaked tx discard, and :memory: exclusion
  {
    const { dbFacade } = require('@konoha/kernel');
    const poolDbPath = path.join(tmpDir, 'test_pool.db');
    const zeroDbPath = path.join(tmpDir, 'test_pool_zero_idle.db');
    const hasOpenFd = (targetPath: string): boolean => {
      if (process.platform !== 'linux') return false;
      const resolved = path.resolve(targetPath);
      try {
        for (const fd of fs.readdirSync('/proc/self/fd')) {
          try {
            if (fs.readlinkSync(`/proc/self/fd/${fd}`) === resolved) return true;
          } catch { /* fd closed or vanished during directory scan */ }
        }
      } catch { /* /proc/self/fd unavailable outside standard procfs */ }
      return false;
    };

    try {
      dbFacade.setPoolIdleMs(500);

      const p1 = dbFacade.acquirePooledConnection(poolDbPath, false);
      p1.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);');
      p1.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('a', '1')").run();
      assert.strictEqual(p1.open, true);
      p1.close();
      assert.strictEqual(p1.open, false, 'closed pooled lease must report open=false');

      const p2 = dbFacade.acquirePooledConnection(poolDbPath, false);
      assert.strictEqual(p2.prepare("SELECT v FROM kv WHERE k = 'a'").get().v, '1');
      p2.close();

      // Tainted transaction leak must discard the underlying pooled handle cleanly
      const tainted = dbFacade.acquirePooledConnection(poolDbPath, false);
      tainted.exec('BEGIN IMMEDIATE');
      tainted.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('b', 'uncommitted')").run();
      tainted.close();
      const afterTaint = dbFacade.acquirePooledConnection(poolDbPath, false);
      assert.strictEqual(afterTaint.inTransaction, false, 'new lease after leaked tx must not stay inside transaction');
      assert.strictEqual(afterTaint.prepare("SELECT v FROM kv WHERE k = 'b'").get(), undefined);
      afterTaint.close();

      // File replacement (new dev:ino) must invalidate cached handle cleanly
      dbFacade.closePooledConnections(poolDbPath);
      const replacementDb = new Database(poolDbPath + '.new');
      replacementDb.exec('CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT); INSERT INTO kv VALUES (\'a\', \'2\');');
      replacementDb.close();
      const first = dbFacade.acquirePooledConnection(poolDbPath, false);
      first.close();
      // NTFS forbids renaming over an open SQLite handle (EPERM); POSIX keeps the handle open to prove dev:ino swap invalidation.
      if (process.platform === 'win32') {
        dbFacade.closePooledConnections(poolDbPath);
      }
      fs.renameSync(poolDbPath + '.new', poolDbPath);
      const afterSwap = dbFacade.acquirePooledConnection(poolDbPath, false);
      assert.strictEqual(afterSwap.prepare("SELECT v FROM kv WHERE k = 'a'").get().v, '2');
      afterSwap.close();

      // :memory: must remain isolated (never pooled across calls)
      const m1 = dbFacade.acquirePooledConnection(':memory:', false);
      m1.exec('CREATE TABLE t (x INTEGER)');
      m1.close();
      const m2 = dbFacade.acquirePooledConnection(':memory:', false);
      assert.throws(() => m2.prepare('SELECT * FROM t').all(), /no such table/);
      m2.close();

      // Regression: _poolIdleMs = 0 must immediately destroy underlying handle on .close() so rename/cleanup never hits EPERM
      const nextZeroDbPath = path.join(tmpDir, 'test_pool_zero_idle.db.new');
      dbFacade.setPoolIdleMs(0);
      const z1 = dbFacade.acquirePooledConnection(zeroDbPath, false);
      z1.exec("CREATE TABLE t_zero (v TEXT); INSERT INTO t_zero VALUES ('old');");
      if (process.platform === 'linux') {
        assert.strictEqual(hasOpenFd(zeroDbPath), true, 'active lease must hold an open fd');
      }
      z1.close();
      assert.strictEqual(z1.open, false, 'zero-idle pooled lease must report open=false');
      if (process.platform === 'linux') {
        assert.strictEqual(hasOpenFd(zeroDbPath), false, 'zero-idle pool must close underlying fd immediately on .close()');
      }
      const zSwap = new Database(nextZeroDbPath);
      zSwap.exec("CREATE TABLE t_zero (v TEXT); INSERT INTO t_zero VALUES ('replaced');");
      zSwap.close();
      fs.renameSync(nextZeroDbPath, zeroDbPath);
      const z2 = dbFacade.acquirePooledConnection(zeroDbPath, false);
      assert.strictEqual(z2.prepare('SELECT v FROM t_zero').get().v, 'replaced');
      z2.close();

      // Regression: setPoolIdleMs(0) must immediately close already-idle pooled handles while setPoolIdleMs(500) keeps reuse active
      dbFacade.setPoolIdleMs(500);
      const idleWarm = dbFacade.acquirePooledConnection(zeroDbPath, false);
      idleWarm.close();
      if (process.platform === 'linux') {
        assert.strictEqual(hasOpenFd(zeroDbPath), true, '500ms pool idle must keep handle open for reuse');
      }
      dbFacade.setPoolIdleMs(0);
      if (process.platform === 'linux') {
        assert.strictEqual(hasOpenFd(zeroDbPath), false, 'setPoolIdleMs(0) must destroy idle pooled handles synchronously');
      }
      const nextFlushDb = new Database(nextZeroDbPath);
      nextFlushDb.exec("CREATE TABLE t_zero (v TEXT); INSERT INTO t_zero VALUES ('flushed');");
      nextFlushDb.close();
      fs.renameSync(nextZeroDbPath, zeroDbPath);
      const afterFlush = dbFacade.acquirePooledConnection(zeroDbPath, false);
      assert.strictEqual(afterFlush.prepare('SELECT v FROM t_zero').get().v, 'flushed');
      afterFlush.close();
    } finally {
      dbFacade.setPoolIdleMs(-1);
      dbFacade.closePooledConnections(poolDbPath);
      dbFacade.closePooledConnections(zeroDbPath);
    }
  }

  // Additional DB safety, checkpoint, savings, and driver remediation checks
  {
    const { spawnSync } = require('child_process');
    const dbMod = require('../dist/src/db');
    const { dbRecovery, dbSavings } = require('@konoha/kernel');
    const { KonohaCheckpointSaver } = require('@konoha/domain');

    const existingBackup = path.join(tmpDir, 'existing.backup.db');
    fs.writeFileSync(existingBackup, 'ORIGINAL_BACKUP_SENTINEL', 'utf8');
    assert.throws(() => dbMod.backupDatabase(existingBackup, path.join(tmpDir, 'missing_source.db'), true));
    assert.strictEqual(fs.readFileSync(existingBackup, 'utf8'), 'ORIGINAL_BACKUP_SENTINEL', 'C5: failed backup must not clobber existing target');

    const rollbackDir = path.join(tmpDir, 'rollback_test');
    fs.mkdirSync(rollbackDir, { recursive: true });
    const targetDb = path.join(rollbackDir, 'target.db');
    const stagedDb = path.join(rollbackDir, 'staged.db');
    const c1 = new Database(targetDb);
    c1.exec("CREATE TABLE keep(v TEXT); INSERT INTO keep VALUES ('safe');");
    c1.close();
    const c2 = new Database(stagedDb);
    c2.exec("CREATE TABLE keep(v TEXT); INSERT INTO keep VALUES ('staged');");
    c2.close();
    assert.throws(
      () => dbRecovery.restoreDatabase({
        dbPath: targetDb,
        backupPath: stagedDb,
        targetPath: targetDb,
        force: true,
        _simulateAtomicFailure: true
      }),
      /original database preserved/
    );
    const verify = new Database(targetDb);
    const keepRow = verify.prepare('SELECT v FROM keep').get();
    verify.close();
    assert.strictEqual(keepRow.v, 'safe', 'C5: rollback must restore original database after failure');

    assert.throws(() => new Database(':memory:', { timeout: -5 }), RangeError);
    const corruptCkptDb = new Database(':memory:');
    const saver = new KonohaCheckpointSaver(corruptCkptDb);
    saver.setup();
    corruptCkptDb.prepare(
      'INSERT INTO lg_checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('bad-th', '', 'ck-1', null, 'json', '{corrupt-json', '{}');
    assert.throws(() => saver.getLatestCheckpointSync({ threadId: 'bad-th' }), /Corrupt checkpoint/);
    const ckptList: unknown[] = [];
    saver.db.prepare(
      'INSERT INTO lg_checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('good-th', '', 'ck-2', null, 'json', '{}', JSON.stringify({ 'user-id': 'alice' }));
    for await (const item of saver.list({ configurable: { thread_id: 'good-th' } }, { filter: { 'user-id': 'alice' } })) {
      ckptList.push(item);
    }
    assert.strictEqual(ckptList.length, 1, 'H11: quoted metadata filter key with hyphen must match');
    corruptCkptDb.close();

    // NEW-H1/M10: read-only getSavingsReport vs sanitize:true, plus empty DB and :memory:
    const savingsDbPath = path.join(tmpDir, 'savings_test.db');
    const sConn = dbMod.getConnection(savingsDbPath, false);
    dbMod.setupSchema(sConn);
    sConn.prepare(
      "INSERT INTO tool_calls (tool, query, returned_bytes, total_library_bytes, bytes_saved, tokens_saved, agent, client) VALUES ('yamanaka', 'q', 10, 5000, 4990, 1247, 'yamanaka', 'opencode')"
    ).run();
    sConn.close();
    dbSavings.getSavingsReport(savingsDbPath);
    const verifyRo = dbMod.getConnection(savingsDbPath, false);
    const rowAfterRo = verifyRo.prepare("SELECT total_library_bytes, bytes_saved FROM tool_calls WHERE tool = 'yamanaka'").get();
    verifyRo.close();
    assert.strictEqual(rowAfterRo.total_library_bytes, 5000, 'M10: read-only getSavingsReport must not mutate tool_calls');
    dbSavings.getSavingsReport(savingsDbPath, { sanitize: true });
    const verifyRw = dbMod.getConnection(savingsDbPath, false);
    const rowAfterSanitize = verifyRw.prepare("SELECT total_library_bytes, bytes_saved FROM tool_calls WHERE tool = 'yamanaka'").get();
    verifyRw.close();
    assert.strictEqual(rowAfterSanitize.total_library_bytes, 10);
    assert.strictEqual(rowAfterSanitize.bytes_saved, 0);

    const emptyDbPath = path.join(tmpDir, 'empty_savings.db');
    const emptyConn = new Database(emptyDbPath);
    emptyConn.close();
    assert.strictEqual(dbSavings.getSavingsReport(emptyDbPath).alltime.calls, 0);
    assert.strictEqual(dbSavings.getSavingsReport(':memory:').alltime.calls, 0);

    const pruneMissing = spawnSync(
      process.execPath,
      [path.join(__dirname, '..', 'packages', 'domain', 'dist', 'agent_stats.js'), '--prune'],
      { encoding: 'utf8' }
    );
    assert.strictEqual(pruneMissing.status, 1);

    const drv = new Database(':memory:');
    drv.exec('CREATE TABLE d_test (id INTEGER PRIMARY KEY, val TEXT)');
    const stmt = drv.prepare('INSERT INTO d_test (val) VALUES (:val)');
    const splitNonPlain = stmt._splitBindArgs([new Date(), /re/]);
    assert.strictEqual(splitNonPlain.named, null);
    assert.strictEqual(splitNonPlain.positional.length, 2);
    drv.close();
  }

  console.log('test_db_transactions: PASS');
} finally {
  try { require('@konoha/kernel').dbFacade.closePooledConnections(); } catch (_) {}
  tryRmSyncWithRetry(tmpDir, { label: 'test_db_transactions' });
}
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
