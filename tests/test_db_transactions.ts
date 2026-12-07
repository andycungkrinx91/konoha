'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const Database = require('@konoha/kernel').SqliteDatabase;
const personaMemory = require('@konoha/domain').personaMemory;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_tx_test_'));
const dbPath = path.join(tmpDir, 'test_tx.db');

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

    dbFacade.closePooledConnections(poolDbPath);
  }

  console.log('test_db_transactions: PASS');
} finally {
  try { require('@konoha/kernel').dbFacade.closePooledConnections(); } catch (_) {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
