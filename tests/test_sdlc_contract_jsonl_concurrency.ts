#!/usr/bin/env node
'use strict';

/**
 * End-to-end verification suite for:
 * 1. Elimination of internal markdown SDLC artifacts (plan.md, delegated.md, finding.md)
 *    in favor of contract JSONL records.
 * 2. Multi-harness concurrency protection (zero overlap/collision between simultaneous clients).
 * 3. Database persistence of contracts in SQLite (sdlc_contracts & sdlc_tasks) for resilient
 *    disconnection, crash recovery, and session resume.
 * 4. Reporting pipeline integration using JSONL and DB contracts.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('os');
const path = require('path');

const REPO = path.resolve(__dirname, '..');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-contract-test-home-'));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-contract-test-ws-'));
const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-contract-test-db-'));

const { execFileSync } = require('node:child_process');

const savedEnv = { ...process.env };
process.env.HOME = home;
process.env.KONOHA_DB_PATH = path.join(dbDir, 'konoha.db');
process.env.KONOHA_WORKSPACE_ROOT = workspace;
delete process.env.KONOHA_TASK_ID;
delete process.env.KONOHA_FORCE_AISLOP_GATE;

fs.writeFileSync(path.join(workspace, 'app.js'), 'function greet(name) { return "hi " + name; }\nmodule.exports = { greet };\n');
execFileSync('git', ['init', '-q'], { cwd: workspace });
execFileSync('git', ['add', '-A'], { cwd: workspace });
execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: workspace });

const db = require(path.join(REPO, 'dist', 'src', 'db.js'));
db.setupSchema(db.getConnection());

const sdlc = require(path.join(REPO, 'dist', 'src', 'workflow', 'kage-reviewer', 'sdlc_manager.js'));
const contractStore = require(path.join(REPO, 'dist', 'src', 'workflow', 'kage-reviewer', 'sdlc_contract_store.js'));
const agentManager = require(path.join(REPO, 'dist', 'src', 'agent_manager.js'));
const gates = require(path.join(REPO, 'dist', 'src', 'mcp', 'workflow_gates.js'));
const gatePayload = require(path.join(REPO, 'dist', 'src', 'mcp', 'gate_payload.js'));
const server = require(path.join(REPO, 'dist', 'src', 'file_tools_mcp.js'));

let rpcId = 100;
async function callTool(name, args) {
  const res = await server.handleToolCall(rpcId++, {
    name,
    arguments: JSON.stringify(args)
  });
  return JSON.parse(res.result.content[0].text);
}

async function runSuite() {
  console.log('Running test_sdlc_contract_jsonl_concurrency suite...');

  // Elimination of markdown artifacts and rejection of retired file IPC
  console.log('1. Checking retired file IPC rejection and contract.jsonl enforcement...');
  for (const forbidden of ['plan.md', 'delegated.md', 'finding.md', 'findings.md', 'prompt.md', 'delegate.md']) {
    const valRes = agentManager.validateTaskInput({ task: `Please inspect the task in ${forbidden}` });
    assert.strictEqual(valRes.ok, false, `Task referencing ${forbidden} must be rejected`);
    assert.strictEqual(valRes.reason, 'retired_file_ipc');
    const valResFile = agentManager.validateTaskInput({ file: forbidden, task: 'Execute work' });
    assert.strictEqual(valResFile.ok, false, `file=${forbidden} must be rejected`);
  }

  // Gate 1 writes contract.jsonl and NEVER creates plan.md
  console.log('2. Verifying Gate 1 plan emission to contract.jsonl & SQLite...');
  const taskDir1 = path.join(home, 'task_test_1');
  const planText = '# Implementation Plan\n\n- [anbu]: Create user authentication endpoint\n- [jonin]: Build login form';
  const g1Res = JSON.parse(gates.buildGate1Prompt({ tasks: [] }, taskDir1, 'task_root_1', planText));

  assert.ok(fs.existsSync(path.join(taskDir1, 'contract.jsonl')), 'Gate 1 must create contract.jsonl');
  assert.ok(!fs.existsSync(path.join(taskDir1, 'plan.md')), 'Gate 1 must NOT create internal plan.md');

  const jsonlRecords = contractStore.readContractJsonlRecords(taskDir1);
  assert.ok(jsonlRecords.length >= 1, 'contract.jsonl must contain at least 1 record');
  const planRecord = jsonlRecords.find((r) => r.record_type === 'plan');
  assert.ok(planRecord, 'contract.jsonl must contain a plan record');
  assert.strictEqual(planRecord.content, planText);

  // Verify plan also stored in SQLite sdlc_contracts
  const dbContracts = sdlc.getContracts('task_root_1');
  assert.ok(dbContracts.length >= 1, 'SQLite sdlc_contracts must store contract records');
  const dbPlan = dbContracts.find((c) => c.record_type === 'plan');
  assert.ok(dbPlan, 'SQLite sdlc_contracts must contain plan contract');
  assert.strictEqual(dbPlan.payload.plan, planText);

  // Verify gate_payload.readPlanArtifact reads from contract.jsonl
  const resolvedPlanText = gatePayload.readPlanArtifact(taskDir1);
  assert.strictEqual(resolvedPlanText, planText, 'readPlanArtifact must recover plan from contract.jsonl');

  // Multi-Harness Concurrency Protection: Zero collision between simultaneous clients
  console.log('3. Verifying multi-harness concurrency protection & isolation...');
  const sessA = 'sess-harness-antigravity';
  const sessB = 'sess-harness-cursor';

  // Harness A runs sannin
  const tA = await callTool('sannin', {
    prompt: '/konoha build auth service',
    project_path: workspace,
    session_id: sessA,
    client: 'antigravity'
  });
  console.log('tA is:', tA);
  assert.strictEqual(tA.status, 'awaiting_human');
  assert.strictEqual(tA.client, 'antigravity');
  const dirA = tA.task_dir;
  const taskIdA = tA.task_id;
  assert.ok(dirA.includes('antigravity'), `Harness A dir must be isolated under antigravity: ${dirA}`);

  // Harness B runs sannin simultaneously on same workspace
  const tB = await callTool('sannin', {
    prompt: '/konoha design landing page',
    project_path: workspace,
    session_id: sessB,
    client: 'cursor'
  });
  assert.strictEqual(tB.status, 'awaiting_human');
  assert.strictEqual(tB.client, 'cursor');
  const dirB = tB.task_dir;
  const taskIdB = tB.task_id;
  assert.ok(dirB.includes('cursor'), `Harness B dir must be isolated under cursor: ${dirB}`);

  assert.notStrictEqual(dirA, dirB, 'Harness A and B must have completely isolated task directories');
  assert.notStrictEqual(taskIdA, taskIdB, 'Harness A and B must have distinct task IDs');

  // Verify scoped database isolation
  const tasksA = sdlc.listTasks({ client: 'antigravity', sessionId: sessA, projectPath: workspace });
  const tasksB = sdlc.listTasks({ client: 'cursor', sessionId: sessB, projectPath: workspace });

  assert.ok(tasksA.some((t) => t.id === taskIdA), 'Harness A task list must contain task A');
  assert.ok(!tasksA.some((t) => t.id === taskIdB), 'Harness A task list must NOT contain task B');

  assert.ok(tasksB.some((t) => t.id === taskIdB), 'Harness B task list must contain task B');
  assert.ok(!tasksB.some((t) => t.id === taskIdA), 'Harness B task list must NOT contain task A');

  // Progress Harness A with Gate 1 approval & agent reporting
  console.log('4. Approving Gate 1 on Harness A and reporting via report_from_agent...');
  const appA = await callTool('sannin', {
    task_dir: dirA,
    choice: '1. Compact and approve',
    project_path: workspace,
    session_id: sessA,
    client: 'antigravity'
  });
  assert.strictEqual(appA.status, 'spawn_pending');

  // Harness B remains pending Gate 1 approval without interference
  const checkB = await callTool('sannin', {
    task_dir: dirB,
    project_path: workspace,
    session_id: sessB,
    client: 'cursor'
  });
  assert.strictEqual(checkB.status, 'awaiting_human', 'Harness B must remain paused at Gate 1');

  // Report from assigned specialist for Harness A slice
  const sliceA = appA.spawn_pending[0];
  const reportingAgent = sliceA.agent || 'anbu';
  const repA = await callTool('report_from_agent', {
    agent: reportingAgent,
    task_id: sliceA.task_id,
    task_dir: dirA,
    project_path: workspace,
    session_id: sessA,
    status: 'completed',
    summary: 'Auth routes implemented and tested',
    files_modified: ['auth.js'],
    validation: ['node test/auth.test.js exited 0']
  });
  assert.strictEqual(repA.task_status, 'completed');
  assert.strictEqual(repA.verified, true);

  // Verify report was persisted in contract.jsonl and SQLite
  const jsonlRecordsA = contractStore.readContractJsonlRecords(dirA);
  const repRecordA = jsonlRecordsA.find((r) => r.record_type === 'report');
  assert.ok(repRecordA, 'contract.jsonl in Harness A must record agent report');
  assert.strictEqual(repRecordA.agent, reportingAgent);
  assert.strictEqual(repRecordA.summary, 'Auth routes implemented and tested');

  const dbContractsA = sdlc.getContracts(taskIdA);
  assert.ok(dbContractsA.some((c) => c.record_type === 'report'), 'SQLite sdlc_contracts must store report record');

  // Resilient session resume & crash recovery
  console.log('5. Verifying disconnection resilience and state resume...');
  // Simulate client crash/disconnect and recovery
  const resumedTask = sdlc.resumeTask(taskIdA, { client: 'antigravity', sessionId: sessA });
  assert.ok(resumedTask, 'Resuming task must succeed');
  assert.ok(resumedTask.evidence && resumedTask.evidence.resumed_at, 'Resumed task must have updated heartbeat');

  // Verify stale lease reconciliation and restart emit scoped contract records
  const staleScopedId = 'task_stale_scoped_a';
  sdlc.createTask({
    id: staleScopedId,
    description: 'Scoped stale task for reconciliation contract test',
    status: 'in_progress',
    project_path: workspace,
    session_id: sessA,
    client: 'antigravity'
  });
  const staleDb = db.getConnection();
  staleDb.prepare('UPDATE sdlc_tasks SET updated_at = ? WHERE id = ?').run(new Date(Date.now() - 45 * 60 * 1000).toISOString(), staleScopedId);
  staleDb.close();

  const recon = sdlc.reconcileStaleTasks({ maxAgeMs: 30 * 60 * 1000 });
  assert.ok(recon.reconciled_ids.includes(staleScopedId), 'Scoped stale task must be reconciled');
  const reconContract = sdlc.getContracts(staleScopedId).find((c) => c.record_type === 'status_timed_out');
  assert.ok(reconContract, 'reconcileStaleTasks must write status_timed_out contract');
  assert.strictEqual(reconContract.session_id, sessA);
  assert.strictEqual(reconContract.client, 'antigravity');

  const restartedScoped = sdlc.restartTask(staleScopedId, { status: 'in_progress' });
  assert.ok(restartedScoped && restartedScoped.status === 'in_progress');
  const restartContract = sdlc.getContracts(staleScopedId).find((c) => c.record_type === 'status_in_progress');
  assert.ok(restartContract, 'restartTask must write status_in_progress contract');
  assert.strictEqual(restartContract.session_id, sessA);
  assert.strictEqual(restartContract.client, 'antigravity');

  console.log('test_sdlc_contract_jsonl_concurrency: ALL TESTS PASSED ✓');
}

runSuite()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => {
    process.env = savedEnv;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(dbDir, { recursive: true, force: true });
  });
