#!/usr/bin/env node
'use strict';

/**
 * YOLO mode end to end on a bare database.
 *  1. `konoha mode yolo` must work before any project row exists (it used to
 *     fail with "no such table: projects").
 *  2. YOLO persists as hitl_mode=disabled and reads back.
 *  3. YOLO skips Gate 1 while HITL still pauses.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_yolo_fresh_'));
const dbPath = path.join(root, 'konoha.db');
const projectDir = path.join(root, 'project');
fs.mkdirSync(projectDir, { recursive: true });

process.env.KONOHA_DB_PATH = dbPath;
const env = { ...process.env, KONOHA_DB_PATH: dbPath, HOME: root, USERPROFILE: root };

try {
  const sdlcManager = require(path.join(REPO_ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'sdlc_manager'));

  // Write path on a database with no projects table.
  const written = sdlcManager.setProjectSdlcConfig(projectDir, { hitl_mode: 'disabled' }, dbPath);
  assert.strictEqual(written.hitl_mode, 'disabled', 'setProjectSdlcConfig must persist YOLO on a bare DB');
  console.log('  ok   mode set works on a database without a projects table');

  // Read path.
  const readBack = sdlcManager.getProjectSdlcConfig(projectDir, dbPath);
  assert.strictEqual(readBack.hitl_mode, 'disabled', 'YOLO must read back as disabled');
  console.log('  ok   YOLO persists and reads back');

  // CLI round-trip.
  const cli = path.join(REPO_ROOT, 'dist', 'bin', 'cli.js');
  const yolo = spawnSync(process.execPath, [cli, 'mode', 'yolo', '--project', projectDir, '--json'], { encoding: 'utf8', env, timeout: 120000 });
  assert.strictEqual(yolo.status, 0, `konoha mode yolo must exit 0, got ${yolo.status}: ${yolo.stdout}${yolo.stderr}`);
  const payload = JSON.parse(yolo.stdout.trim());
  assert.strictEqual(payload.hitl_mode, 'disabled', 'CLI must report hitl_mode=disabled');
  assert.ok(payload.invariant.includes('YOLO skips both'), 'CLI must state the YOLO precedence');
  console.log('  ok   konoha mode yolo reports disabled + invariant');

  // YOLO skips Gate 1 outright; the HITL control scene covers the enforced path.
  const launcher = path.join(REPO_ROOT, 'dist', 'src', 'file_tools_launcher.js');
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'yolo-test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sannin', arguments: { prompt: 'Add a note to README.md', project_path: projectDir, client: 'opencode', auto_signoff: true } } }
  ].map((r) => JSON.stringify(r)).join('\n') + '\n';
  const call = spawnSync(process.execPath, [launcher], { input: requests, encoding: 'utf8', env, timeout: 240000, cwd: projectDir });
  let result: Record<string, any> | null = null;
  for (const line of (call.stdout || '').split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    try {
      const event = JSON.parse(line);
      if (event.id === 2 && event.result?.content?.[0]?.text) result = JSON.parse(event.result.content[0].text);
    } catch { /* non-JSON log line */ }
  }
  if (result === null) {
    throw new Error(`sannin returned no JSON result: ${(call.stdout || '').slice(0, 200)} ${(call.stderr || '').slice(0, 200)}`);
  }
  assert.notStrictEqual(result.status, 'awaiting_human', `YOLO must skip Gate 1, got status=${result.status}`);
  assert.strictEqual(result.hitl_gate, undefined, `YOLO must not raise a gate, got ${result.hitl_gate}`);
  console.log('  ok   YOLO skips Gate 1 outright');

  // Back to HITL.
  const hitl = spawnSync(process.execPath, [cli, 'mode', 'hitl', '--project', projectDir, '--json'], { encoding: 'utf8', env, timeout: 120000 });
  assert.strictEqual(hitl.status, 0, 'konoha mode hitl must exit 0');
  assert.strictEqual(JSON.parse(hitl.stdout.trim()).hitl_mode, 'enabled', 'HITL must restore enabled');
  console.log('  ok   konoha mode hitl restores gates');

  console.log('\nYOLO mode tests passed.\n');
} finally {
  rmSyncWithRetry(root, { maxRetries: 10, retryDelayMs: 100 });
}