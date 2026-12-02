#!/usr/bin/env node
'use strict';

/**
 * Workflow surfaces per harness: Todo directive, gate envelope (picker + brief),
 * and plan approval routing. Every supported client must get a control that its
 * API actually offers; a harness without a todo tool gets an artifact fallback
 * instead of an invented tool name.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const LAUNCHER = path.join(REPO_ROOT, 'dist', 'src', 'file_tools_launcher.js');
const { buildClientTodoDirective } = require(path.join(REPO_ROOT, 'dist', 'src', 'mcp', 'todo_walkthrough_sync.js'));

const CLIENTS = {
  antigravity: { todo: 'task_boundary', transport: 'native_tool', picker: 'ask_question' },
  omp: { todo: 'todo_write', transport: 'native_tool', picker: 'ask' },
  claudecode: { todo: 'TodoWrite', transport: 'native_tool', picker: 'AskUserQuestion' },
  opencode: { todo: 'todowrite', transport: 'chat_choice', picker: null },
  codex: { todo: 'update_plan', transport: 'chat_choice', picker: null },
  cursor: { todo: 'TodoWrite', transport: 'chat_choice', picker: null },
  commandcode: { todo: 'TodoWrite', transport: 'chat_choice', picker: null },
  pi: { todo: 'todo_write', transport: 'chat_choice', picker: null }
};

const ALIASES = { claude: 'claudecode', agy: 'antigravity', 'antigravity-cli': 'antigravity' };

const todos = [
  { id: 'step_1', content: 'Scan the tree with @genin', status: 'completed', agent: 'genin' },
  { id: 'step_2', content: 'Patch the guard with @anbu', status: 'in_progress', agent: 'anbu' }
];
const walkthrough = [
  { step: 1, title: 'Discovery', agent: 'genin', status: 'completed' },
  { step: 2, title: 'Implementation', agent: 'anbu', status: 'in_progress' }
];

for (const [client, expected] of Object.entries(CLIENTS)) {
  const directive = buildClientTodoDirective(client, todos, walkthrough, { taskDir: '/tmp/workflow-surfaces' });
  assert.strictEqual(directive.native_tool, expected.todo, `${client} must use ${expected.todo}`);
  assert.ok(directive.markdown_checklist.includes('step_2'), `${client} checklist must list the active slice`);
  assert.ok(directive.native_payload && typeof directive.native_payload === 'object', `${client} needs a native payload`);
  assert.ok(String(directive.instruction).includes(directive.native_tool), `${client} instruction must name its tool`);
  if (expected.transport !== 'native_tool') {
    assert.ok(directive.artifact_file === null || typeof directive.artifact_file === 'string', `${client} artifact field must be explicit`);
  }
}
console.log(`  ok   todo directive resolves for ${Object.keys(CLIENTS).length} clients`);

for (const [alias, canonical] of Object.entries(ALIASES)) {
  const aliased = buildClientTodoDirective(alias, todos, walkthrough, { taskDir: '/tmp/workflow-surfaces' });
  const direct = buildClientTodoDirective(canonical, todos, walkthrough, { taskDir: '/tmp/workflow-surfaces' });
  assert.strictEqual(aliased.native_tool, direct.native_tool, `${alias} must resolve like ${canonical}`);
  assert.strictEqual(aliased.client, direct.client, `${alias} must report the canonical client`);
}
console.log('  ok   client aliases resolve to canonical todo tools');

const unknown = buildClientTodoDirective('some-future-harness', todos, walkthrough, { taskDir: '/tmp/workflow-surfaces' });
assert.strictEqual(unknown.artifact_file, 'TODO.md', 'unknown harnesses must fall back to a TODO.md artifact');
assert.ok(!unknown.instruction.includes('undefined'), 'fallback instruction must stay readable');
console.log('  ok   unknown harness falls back to the TODO.md artifact');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_surfaces_'));
const project = path.join(root, 'project');
fs.mkdirSync(project, { recursive: true });
const env = { ...process.env, HOME: root, USERPROFILE: root, KONOHA_DB_PATH: path.join(root, 'db.sqlite') };

function sannin(client, extra = {}) {
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'surfaces', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sannin', arguments: { prompt: 'Add a note to README.md', project_path: project, client, ...extra } } }
  ].map((r) => JSON.stringify(r)).join('\n') + '\n';
  const res = spawnSync(process.execPath, [LAUNCHER], { input: requests, encoding: 'utf8', env, timeout: 240000, cwd: project });
  for (const line of (res.stdout || '').split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    try {
      const event = JSON.parse(line);
      if (event.id === 2 && event.result?.content?.[0]?.text) return JSON.parse(event.result.content[0].text);
    } catch { /* non-JSON log line */ }
  }
  throw new Error(`sannin returned no JSON for ${client}: ${(res.stdout || '').slice(0, 200)}`);
}

try {
  for (const client of Object.keys(CLIENTS)) {
    const gate = sannin(client);
    assert.strictEqual(gate.status, 'awaiting_human', `${client} must pause at Gate 1`);
    assert.ok(gate.picker, `${client} must receive a picker block`);
    assert.strictEqual(gate.picker.transport, CLIENTS[client].transport, `${client} picker transport must match its capability`);
    if (CLIENTS[client].picker) assert.strictEqual(gate.picker.tool, CLIENTS[client].picker, `${client} must name its native question tool`);
    assert.ok(gate.client_todo_directive, `${client} must receive a todo directive with the gate`);
    assert.strictEqual(gate.client_todo_directive.native_tool, CLIENTS[client].todo, `${client} gate todo tool must match`);
    assert.ok(Array.isArray(gate.todos) && gate.todos.length > 0, `${client} gate must carry the todo list`);
    assert.ok('brief' in gate, `${client} gate envelope must carry the brief field`);
  }
  console.log('  ok   gate envelope carries picker, todos, and brief for all eight clients');

  const flowGate = sannin('antigravity');
  const flowApproved = sannin('antigravity', { task_dir: flowGate.task_dir, choice: 'Compact and approve' });
  assert.strictEqual(flowApproved.status, 'spawn_pending', 'Gate 1 approval must dispatch the first slice');
  const flowStatus = JSON.parse(fs.readFileSync(path.join(flowGate.task_dir, 'status.json'), 'utf8'));
  assert.ok(flowStatus.brief && flowStatus.brief.objective, 'approval must persist the generated brief on the task status');
  assert.ok(Array.isArray(flowStatus.tasks) && flowStatus.tasks.length > 0, 'approval must record executable slices');
  console.log('  ok   approval persists the brief and the executable slice list');

  const { formatBriefBlock } = require(path.join(REPO_ROOT, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'brief.js'));
  const block = formatBriefBlock({ objective: 'Prove the brief reaches the executor', validation_criteria: 'node exited 0' });
  assert.ok(block.includes('Objective: Prove the brief reaches the executor'), 'brief block must carry the objective');
  assert.ok(block.includes('Validation: node exited 0'), 'brief block must carry the validation criteria');
  assert.strictEqual(formatBriefBlock(null), '', 'absent brief must render nothing');

  const statusPath = path.join(root, 'brief-status.json');
  fs.writeFileSync(statusPath, JSON.stringify({
    phase: 'execute',
    tasks: [{ id: 'slice_1', task: 'Patch the guard', agent: 'anbu', status: 'pending' }],
    brief: { objective: 'Prove the brief reaches the executor', validation_criteria: 'node exited 0' }
  }, null, 2), 'utf8');
  const { _dispatchExecutePhase } = require(path.join(REPO_ROOT, 'dist', 'src', 'mcp', 'workflow_runner.js'));
  const dispatchPayload = JSON.parse(_dispatchExecutePhase(JSON.parse(fs.readFileSync(statusPath, 'utf8')), root) || '{}');
  assert.strictEqual(dispatchPayload.brief?.objective, 'Prove the brief reaches the executor', 'dispatch payload must hand the brief to the executor');
  console.log('  ok   brief block renders and the dispatch payload carries it');
} finally {
  rmSyncWithRetry(root, { maxRetries: 10, retryDelayMs: 100 });
}

console.log('\nClient workflow surface tests passed.\n');