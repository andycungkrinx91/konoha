#!/usr/bin/env node
'use strict';

/**
 * Gate precedence: YOLO means no approval gates, HITL means both gates, and
 * KONOHA_HITL_MODE=enabled outranks YOLO. State stays in a temp HOME/DB.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI = path.join(REPO_ROOT, 'dist', 'bin', 'cli.js');
const LAUNCHER = path.join(REPO_ROOT, 'dist', 'src', 'file_tools_launcher.js');

function scene(mode, extraEnv) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_precedence_'));
  const project = path.join(root, 'project');
  fs.mkdirSync(project, { recursive: true });
  const env = { ...process.env, HOME: root, USERPROFILE: root, KONOHA_DB_PATH: path.join(root, 'db.sqlite'), ...extraEnv };

  const mcp = (tool, args) => {
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'gate-precedence', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } }
    ].map((r) => JSON.stringify(r)).join('\n') + '\n';
    const res = spawnSync(process.execPath, [LAUNCHER], { input: requests, encoding: 'utf8', env, timeout: 240000, cwd: project });
    for (const line of (res.stdout || '').split('\n')) {
      if (!line.trim().startsWith('{')) continue;
      try {
        const event = JSON.parse(line);
        if (event.id === 2 && event.result?.content?.[0]?.text) return JSON.parse(event.result.content[0].text);
      } catch { /* non-JSON log line */ }
    }
    throw new Error(`${tool} returned no JSON: ${(res.stdout || '').slice(0, 200)}`);
  };

  const modeRes = spawnSync(process.execPath, [CLI, 'mode', mode, '--project', project, '--json'], { encoding: 'utf8', env, timeout: 120000 });
  assert.strictEqual(modeRes.status, 0, `konoha mode ${mode} must succeed`);

  const base = { prompt: 'Add a short note to README.md', project_path: project, client: 'opencode' };
  try {
    const first = mcp('sannin', base);
    if (first.status === 'awaiting_human') return { root, first, completed: null, env, mcp, base, project };

    const statusPath = path.join(first.task_dir, 'status.json');
    const status0 = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    const slice = (status0.tasks || [])[0];
    assert.ok(slice?.dispatch_id, 'auto-approved plan must still record a dispatch id');

    const noop = spawnSync(process.execPath, ['-e', 'process.exit(0)'], { encoding: 'utf8', env });
    mcp('report_from_agent', {
      agent_name: slice.agent || 'kage',
      task_dir: first.task_dir,
      dispatch_id: slice.dispatch_id,
      summary: 'Isolated precedence probe: no-op command, no repository changes.',
      status: 'completed',
      validation: [`node -e process.exit(0) exited ${noop.status}`]
    });
    const completed = mcp('sannin', { ...base, task_dir: first.task_dir });
    return { root, first, completed, env, mcp, base, project };
  } finally {
    rmSyncWithRetry(root, { maxRetries: 10, retryDelayMs: 100 });
  }
}

const yolo = scene('yolo', {});
assert.notStrictEqual(yolo.first.status, 'awaiting_human', 'YOLO must not pause at Gate 1');
assert.strictEqual(yolo.first.hitl_gate, undefined, 'YOLO must not raise a gate');
assert.notStrictEqual(yolo.completed?.status, 'awaiting_human', 'YOLO must not pause at Gate 2');
console.log('  ok   YOLO skips Gate 1 and Gate 2');

const hitl = scene('hitl', {});
assert.strictEqual(hitl.first.status, 'awaiting_human', 'HITL must pause at Gate 1');
assert.ok(String(hitl.first.hitl_gate || '').includes('Gate 1'), 'HITL must raise Gate 1');
assert.ok(hitl.first.picker, 'HITL must deliver a picker for the client');
console.log('  ok   HITL still pauses with a client picker');

const enforced = scene('yolo', { KONOHA_HITL_MODE: 'enabled' });
assert.strictEqual(enforced.first.status, 'awaiting_human', 'KONOHA_HITL_MODE=enabled must outrank YOLO');
assert.ok(String(enforced.first.hitl_gate || '').includes('Gate 1'), 'enforced YOLO run must raise Gate 1');
console.log('  ok   KONOHA_HITL_MODE=enabled outranks YOLO');

const off = scene('hitl', {});
assert.strictEqual(off.first.status, 'awaiting_human', 'control scene must keep the gate');
console.log('\nGate precedence tests passed.\n');