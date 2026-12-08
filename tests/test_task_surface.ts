'use strict';

/**
 * Merged Cluster 7 suite: task client attribution via runtime_state and
 * human-gated vs genuinely stale task reconciliation.
 */

require('./helpers/isolate_db.ts');

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const dbmod = require('../dist/src/db');
const sdlc = require('../dist/src/workflow/kage-reviewer/sdlc_manager');

function testClientAttribution(): void {
  console.log('\n=== 1. Task Client Attribution ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-client-attr-'));
  const tmpDb = path.join(tmpDir, 'attr.db');
  const conn = dbmod.getConnection(tmpDb, false);
  dbmod.setupSchema(conn);
  conn.close();

  try {
    const explicitTask = sdlc.createTask({ description: 'cursor work', client: 'cursor' }, tmpDb);
    assert.strictEqual(explicitTask.client, 'cursor');

    const autoTask = sdlc.createTask({ description: 'auto detected' }, tmpDb);
    assert.ok(autoTask.client && autoTask.client.length > 0, 'client must not be empty; detection regressed');

    const src = fs.readFileSync(require.resolve('../packages/domain/src/workflow/kage-reviewer/sdlc_manager.ts'), 'utf8');
    assert.ok(
      !/client_detection'\);\s*\n\s*return cd\.getActiveClient\(\)/.test(src),
      'getActiveClient must not be called on client_detection'
    );
    assert.ok(src.includes('runtime_state'), 'client resolution must consult runtime_state');
    console.log('  PASS explicit, auto-detected, and runtime_state client attribution verified');
  } finally {
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

function testReconcileHumanGated(): void {
  console.log('\n=== 2. Stale Task Reconciliation & Human Gates ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-reconcile-'));
  const tmpDb = path.join(tmpDir, 'reconcile.db');
  const conn = dbmod.getConnection(tmpDb, false);
  dbmod.setupSchema(conn);

  const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const seed = (id: string, status: string, evidence = '{}') => {
    conn.prepare(`
      INSERT INTO sdlc_tasks (id, description, status, evidence, project_path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, `task ${id}`, status, evidence, '/tmp/proj', old, old);
  };

  const freshHeartbeat = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  seed('t_approval', 'pending_plan_approval');
  seed('t_signoff', 'pending_human_signoff');
  seed('t_running_fresh', 'in_progress', JSON.stringify({ last_heartbeat_at: freshHeartbeat }));
  seed('t_running', 'in_progress');
  seed('t_remediating', 'remediating');
  conn.close();

  const check = dbmod.getConnection(tmpDb, false);
  try {
    const result = sdlc.reconcileStaleTasks({ maxAgeMs: 30 * 60 * 1000 }, tmpDb);
    const statusOf = (id: string) => (check.prepare('SELECT status FROM sdlc_tasks WHERE id = ?').get(id) || {}).status;

    assert.strictEqual(statusOf('t_approval'), 'pending_plan_approval');
    assert.strictEqual(statusOf('t_signoff'), 'pending_human_signoff');
    assert.strictEqual(statusOf('t_running_fresh'), 'in_progress');
    assert.strictEqual(statusOf('t_running'), 'timed_out');
    assert.strictEqual(statusOf('t_remediating'), 'timed_out');
    assert.strictEqual(result.reconciled_count, 2);
    assert.deepStrictEqual([...result.reconciled_ids].sort(), ['t_remediating', 't_running']);

    const again = sdlc.reconcileStaleTasks({ maxAgeMs: 30 * 60 * 1000 }, tmpDb);
    assert.strictEqual(again.reconciled_count, 0);
    assert.strictEqual(statusOf('t_approval'), 'pending_plan_approval');
    assert.strictEqual(statusOf('t_signoff'), 'pending_human_signoff');
    assert.strictEqual(statusOf('t_running_fresh'), 'in_progress');
    console.log('  PASS human-gated preservation and stale reconciliation verified');
  } finally {
    check.close();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

function run(): void {
  console.log('Running test_task_surface merged suite...');
  testClientAttribution();
  testReconcileHumanGated();
  console.log('\nAll test_task_surface assertions passed cleanly!');
}

run();
