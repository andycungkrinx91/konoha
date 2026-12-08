'use strict';

/**
 * Merged Cluster 7 suite: YOLO vs HITL Gate 1/2 precedence and YOLO mode
 * persistence + Gate 1 skipping on a bare database without a projects table.
 */

const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const REPO_ROOT = path.resolve(__dirname, '..');
const CLI = path.join(REPO_ROOT, 'dist', 'bin', 'cli.js');
const LAUNCHER = path.join(REPO_ROOT, 'dist', 'src', 'file_tools_launcher.js');

function parseRpcToolText(stdout: string): Record<string, unknown> {
  for (const line of (stdout || '').split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    try {
      const event = JSON.parse(line);
      if (event.id === 2 && event.result?.content?.[0]?.text) {
        return JSON.parse(event.result.content[0].text);
      }
    } catch (parseErr) {
      void parseErr;
    }
  }
  throw new Error(`RPC response contained no JSON tool text: ${(stdout || '').slice(0, 200)}`);
}

function runGatePrecedenceScene(mode: string, extraEnv: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_precedence_'));
  const project = path.join(root, 'project');
  fs.mkdirSync(project, { recursive: true });
  const env = { ...process.env, HOME: root, USERPROFILE: root, KONOHA_DB_PATH: path.join(root, 'db.sqlite'), ...extraEnv };

  const mcp = (tool: string, args: Record<string, unknown>) => {
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'gate-precedence', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool, arguments: args } }
    ].map((r) => JSON.stringify(r)).join('\n') + '\n';
    const res = spawnSync(process.execPath, [LAUNCHER], { input: requests, encoding: 'utf8', env, timeout: 240000, cwd: project });
    return parseRpcToolText(res.stdout);
  };

  const modeRes = spawnSync(process.execPath, [CLI, 'mode', mode, '--project', project, '--json'], { encoding: 'utf8', env, timeout: 120000 });
  assert.strictEqual(modeRes.status, 0, `konoha mode ${mode} must succeed`);

  const base = { prompt: 'Add a short note to README.md', project_path: project, client: 'opencode' };
  try {
    const first = mcp('sannin', base);
    if (first.status === 'awaiting_human') return { first, completed: null };

    const status0 = JSON.parse(fs.readFileSync(path.join(String(first.task_dir), 'status.json'), 'utf8'));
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
    return { first, completed };
  } finally {
    rmSyncWithRetry(root, { maxRetries: 10, retryDelayMs: 100 });
  }
}

function testGatePrecedence(): void {
  console.log('\n=== 1. YOLO / HITL / KONOHA_HITL_MODE Precedence ===');
  const yolo = runGatePrecedenceScene('yolo', {});
  assert.notStrictEqual(yolo.first.status, 'awaiting_human', 'YOLO must not pause at Gate 1');
  assert.strictEqual(yolo.first.hitl_gate, undefined, 'YOLO must not raise a gate');
  assert.notStrictEqual(yolo.completed?.status, 'awaiting_human', 'YOLO must not pause at Gate 2');

  const hitl = runGatePrecedenceScene('hitl', {});
  assert.strictEqual(hitl.first.status, 'awaiting_human', 'HITL must pause at Gate 1');
  assert.ok(String(hitl.first.hitl_gate || '').includes('Gate 1'), 'HITL must raise Gate 1');
  assert.ok(hitl.first.picker, 'HITL must deliver a picker for the client');

  const enforced = runGatePrecedenceScene('yolo', { KONOHA_HITL_MODE: 'enabled' });
  assert.strictEqual(enforced.first.status, 'awaiting_human', 'KONOHA_HITL_MODE=enabled must outrank YOLO');
  assert.ok(String(enforced.first.hitl_gate || '').includes('Gate 1'), 'enforced YOLO run must raise Gate 1');

  const off = runGatePrecedenceScene('hitl', {});
  assert.strictEqual(off.first.status, 'awaiting_human', 'control scene must keep the gate');
  console.log('  ok   YOLO, HITL, and KONOHA_HITL_MODE=enabled precedence verified');
}

function testYoloFreshDb(): void {
  console.log('\n=== 2. YOLO Mode End-to-End on Bare DB ===');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_yolo_fresh_'));
  const dbPath = path.join(root, 'konoha.db');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(projectDir, { recursive: true });
  const prevDbEnv = process.env.KONOHA_DB_PATH;
  process.env.KONOHA_DB_PATH = dbPath;
  const env = { ...process.env, KONOHA_DB_PATH: dbPath, HOME: root, USERPROFILE: root };

  try {
    const sdlcManager = require(path.join(REPO_ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'sdlc_manager'));
    const written = sdlcManager.setProjectSdlcConfig(projectDir, { hitl_mode: 'disabled' }, dbPath);
    assert.strictEqual(written.hitl_mode, 'disabled');
    const readBack = sdlcManager.getProjectSdlcConfig(projectDir, dbPath);
    assert.strictEqual(readBack.hitl_mode, 'disabled');

    const yolo = spawnSync(process.execPath, [CLI, 'mode', 'yolo', '--project', projectDir, '--json'], { encoding: 'utf8', env, timeout: 120000 });
    assert.strictEqual(yolo.status, 0, `konoha mode yolo must exit 0, got ${yolo.status}: ${yolo.stdout}${yolo.stderr}`);
    const payload = JSON.parse(yolo.stdout.trim());
    assert.strictEqual(payload.hitl_mode, 'disabled');
    assert.ok(payload.invariant.includes('YOLO skips both'));

    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'yolo-test', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sannin', arguments: { prompt: 'Add a note to README.md', project_path: projectDir, client: 'opencode', auto_signoff: true } } }
    ].map((r) => JSON.stringify(r)).join('\n') + '\n';
    const call = spawnSync(process.execPath, [LAUNCHER], { input: requests, encoding: 'utf8', env, timeout: 240000, cwd: projectDir });
    const result = parseRpcToolText(call.stdout);
    assert.notStrictEqual(result.status, 'awaiting_human', `YOLO must skip Gate 1, got status=${result.status}`);
    assert.strictEqual(result.hitl_gate, undefined, `YOLO must not raise a gate, got ${result.hitl_gate}`);

    const hitl = spawnSync(process.execPath, [CLI, 'mode', 'hitl', '--project', projectDir, '--json'], { encoding: 'utf8', env, timeout: 120000 });
    assert.strictEqual(hitl.status, 0);
    assert.strictEqual(JSON.parse(hitl.stdout.trim()).hitl_mode, 'enabled');
    console.log('  ok   YOLO fresh DB persistence, Gate 1 skip, and HITL restore verified');
  } finally {
    if (prevDbEnv === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbEnv;
    rmSyncWithRetry(root, { maxRetries: 10, retryDelayMs: 100 });
  }
}

function run(): void {
  console.log('Running test_yolo_surface merged suite...');
  testGatePrecedence();
  testYoloFreshDb();
  console.log('\nAll test_yolo_surface assertions passed cleanly!');
}

run();
