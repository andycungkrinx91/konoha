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
process.env.USERPROFILE = home;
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
  fs.writeFileSync(path.join(workspace, 'auth.js'), 'export const auth = true;\n', 'utf8');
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

  const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

  // O1 & O2: Compact report_from_agent receipt + structured rejection locations
  {
    const { reportFromAgent } = require('../dist/src/mcp/memory_project_context');
    const { checkTokubetsuDeliverables } = require('../dist/src/mcp/report_deliverable_gates');
    const contractStore = require('../dist/src/workflow/kage-reviewer/sdlc_contract_store');

    const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_o1o2_proj_'));
    const taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_o1o2_task_'));
    try {
      fs.mkdirSync(taskDir, { recursive: true });
      fs.writeFileSync(path.join(taskDir, 'status.json'), JSON.stringify({
        task_id: path.basename(taskDir),
        phase: 'execute',
        client: 'omp',
        project_path: projDir,
        prompt: 'Implement backend feature',
        tasks: [
          { id: 'step_1', agent: 'anbu', status: 'in_progress', task: 'Build API handler' },
          { id: 'step_2', agent: 'jonin', status: 'in_progress', task: 'Build landing UI' }
        ]
      }, null, 2), 'utf8');
      fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(projDir, 'src', 'api.ts'), 'export const ok = true;\n', 'utf8');

      const longSummary = 'Completed API handler and verified integration. ' + 'detail '.repeat(260);
      const rawReceipt = reportFromAgent({
        agent: 'anbu', summary: longSummary, status: 'completed', filesCreated: ['src/api.ts'],
        validation: ['node -e "process.exit(0)" exited 0'], taskDir, taskId: 'step_1', projectPath: projDir, client: 'omp'
      }) as string;
      const receipt = JSON.parse(rawReceipt);
      assert.strictEqual(receipt.status, 'recorded');
      assert.strictEqual(receipt.agent, 'anbu');
      assert.strictEqual(receipt.task_status, 'completed');
      assert.strictEqual(receipt.verified, true);
      assert.strictEqual(receipt.reason, null);
      assert.strictEqual(receipt.remediation, null);
      assert.strictEqual(receipt.ui_gate, null);
      assert.strictEqual(receipt.learnings_saved_count, 0);
      assert.strictEqual(receipt.task_id, 'step_1');
      assert.ok(typeof receipt.record_id === 'string' && receipt.record_id.startsWith('ctr_'));
      assert.strictEqual(receipt.summary, undefined);
      assert.strictEqual(receipt.todos, undefined);
      assert.strictEqual(receipt.client_todo_directive, undefined);
      assert.strictEqual(receipt.evidence, undefined);
      assert.strictEqual(receipt.files_created, undefined);

      const jsonl = contractStore.readContractJsonlRecords(taskDir);
      const persisted = jsonl.find((r: Record<string, unknown>) => r.record_id === receipt.record_id);
      assert.ok(persisted && persisted.summary === longSummary);
      const sqliteRows = contractStore.getContracts('step_1');
      assert.ok(sqliteRows.some((r: Record<string, unknown>) => r.id === receipt.record_id));
      const fullBytes = Buffer.byteLength(JSON.stringify(persisted), 'utf8');
      const receiptBytes = Buffer.byteLength(rawReceipt, 'utf8');
      assert.ok(receiptBytes < fullBytes * 0.25);

      const unverifiedReceipt = JSON.parse(reportFromAgent({
        agent: 'anbu', summary: 'Tried running suite without exit code.', status: 'completed',
        filesCreated: ['src/api.ts'], validation: ['looks fine'], taskDir, taskId: 'step_1', projectPath: projDir, client: 'omp'
      }) as string);
      assert.strictEqual(unverifiedReceipt.verified, false);
      assert.strictEqual(unverifiedReceipt.task_status, 'unverified');
      assert.ok(String(unverifiedReceipt.reason).includes('validation'));
      assert.ok(String(unverifiedReceipt.remediation).includes('UNVERIFIED'));

      fs.writeFileSync(path.join(projDir, 'index.html'), [
        '<!doctype html>', '<html>', '<body>', '  <main class="hero-stage">',
        '    <img src="https://picsum.photos/300/200" alt="bad" />', '  </main>', '</body>', '</html>'
      ].join('\n'), 'utf8');
      const uiRejected = JSON.parse(reportFromAgent({
        agent: 'jonin', summary: 'Built hero showcase page.', status: 'completed', filesCreated: ['index.html'],
        validation: ['npm run build exited 0'], taskDir, taskId: 'step_2', projectPath: projDir, client: 'omp', uiSurface: 'marketing'
      }) as string);
      assert.strictEqual(uiRejected.task_status, 'rejected');
      assert.ok(Array.isArray(uiRejected.rejections) && uiRejected.rejections.length > 0);
      const firstUi = uiRejected.rejections[0];
      assert.strictEqual(firstUi.check, 'placeholder');
      assert.strictEqual(firstUi.line, 5);
      assert.strictEqual(firstUi.location, 'index.html:5');
      assert.ok(typeof firstUi.expected === 'string' && firstUi.expected.length > 10);
      assert.ok(String(uiRejected.reason).includes(firstUi.check) && String(uiRejected.reason).includes(firstUi.location));
      assert.ok(String(uiRejected.remediation).includes(firstUi.expected));

      const sloppyDoc = path.join(projDir, 'slop-report.md');
      fs.writeFileSync(sloppyDoc, [
        '# Executive Summary', '',
        "In today's fast-paced digital landscape, let us delve into this comprehensive tapestry.",
        'Furthermore, it is worth noting that moreover, in conclusion, this paradigm shift fosters seamless synergy!'
      ].join('\n'), 'utf8');
      const docGate = checkTokubetsuDeliverables([sloppyDoc], null, 'Drafted executive report.', 'completed');
      assert.strictEqual(docGate.finalStatus, 'rejected');
      assert.ok(Array.isArray(docGate.rejections) && docGate.rejections.length > 0);
      const d0 = docGate.rejections[0];
      assert.ok(d0.check && d0.file && typeof d0.line === 'number' && d0.location.endsWith(`:${d0.line}`));
      assert.ok(d0.expected.includes('exceeds 3.0%'));
      assert.ok(docGate.summary.includes(d0.check) && docGate.summary.includes(d0.location));
      const docRejected = JSON.parse(reportFromAgent({
        agent: 'tokubetsu-jonin', summary: 'Drafted executive report.', status: 'completed',
        filesCreated: [sloppyDoc], validation: ['npm test exited 0'], taskDir, taskId: 'step_doc', projectPath: projDir, client: 'omp'
      }) as string);
      assert.strictEqual(docRejected.task_status, 'rejected');
      assert.ok(String(docRejected.reason).includes('exceeds 3.0%') && String(docRejected.reason).includes(d0.location));
    } finally {
      tryRmSyncWithRetry(projDir, { label: 'o1o2-proj' });
      tryRmSyncWithRetry(taskDir, { label: 'o1o2-task' });
    }
  }

  // O5: Compact child_replies & bounded CLI fallback spawn directives
  {
    const { buildSpawnDirective } = require('../dist/src/mcp/lazy_subagent');
    const { executeNode } = require('../dist/src/mcp/langgraph/nodes/execute');
    const { buildCompactChildBranchResult, CLI_FALLBACK_EXCERPT_BYTES } = require('../dist/src/mcp/langgraph/nodes/execute_reply_helpers');
    assert.strictEqual(CLI_FALLBACK_EXCERPT_BYTES, 240);

    const longPrompt = 'Task context with single\'quotes and backticks`removed`. ' + 'segment '.repeat(180);
    const nativeDirective = buildSpawnDirective({ client: 'omp', agent: 'anbu', projectPath: '/tmp/proj', prompt: longPrompt });
    assert.ok(nativeDirective.startsWith('## Spawn (mandatory)'));
    const fallbackMatch = nativeDirective.match(/CLI fallback: `([^`]+)`/);
    assert.ok(fallbackMatch && fallbackMatch[1].includes('--task ') && fallbackMatch[1].includes('--execute') && fallbackMatch[1].length < 480);

    const cliDirective = buildSpawnDirective({ client: 'cli', agent: 'anbu', projectPath: '/tmp/proj', prompt: "Check 'quoting' integrity " + 'segment '.repeat(40) });
    assert.ok(!cliDirective.includes('(CLI fallback:') && cliDirective.includes('CLI fallback: `rtk konoha run-agent') && cliDirective.includes("'\\''"));

    const branchResult = buildCompactChildBranchResult({
      spawnRes: {
        agent: 'anbu', client: 'omp', record_id: 'ctr_child_99', child_pid: 4242, exit_code: 0,
        read_only_enforced: false, instructions: 'HUGE PROMPT ' + 'x'.repeat(2000), stdout: 'HUGE STDOUT ' + 'y'.repeat(2000)
      },
      taskId: 'slice_o5', targetAgent: 'anbu', client: 'omp', verifiedSummary: 'Slice done',
      validation: ['pnpm typecheck exited 0'], combinedSteers: [], steeringDirective: undefined
    });
    assert.strictEqual(branchResult.record_id, 'ctr_child_99');
    assert.strictEqual(branchResult.instructions, undefined);
    assert.strictEqual(branchResult.stdout, undefined);

    const taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_o5_exec_'));
    const projDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_o5_proj_'));
    try {
      const st = {
        task_id: path.basename(taskDir), phase: 'execute', client: 'omp', project_path: projDir, prompt: 'Execute O5 slice',
        tasks: [{ id: 'slice_1', agent: 'anbu', status: 'pending', task: 'Run build check' }]
      };
      fs.writeFileSync(path.join(taskDir, 'status.json'), JSON.stringify(st, null, 2), 'utf8');
      const out = await executeNode({
        taskDir, projectPath: projDir, client: 'omp', status: st,
        subagentSpawner: async () => ({
          ok: true, agent: 'anbu', client: 'omp', record_id: 'ctr_exec_1',
          summary: 'Completed build check', child_execution_verified: true, exit_code: 0, status: 'completed'
        })
      });
      assert.ok(Array.isArray(out.child_replies) && out.child_replies.length === 1);
      assert.deepStrictEqual(out.child_replies[0], { status: 'completed', task_id: 'slice_1', agent: 'anbu', record_id: 'ctr_exec_1' });
      assert.strictEqual(out.task_id, path.basename(taskDir));
      assert.strictEqual(out.record_id, 'ctr_exec_1');
      assert.strictEqual(out.report, undefined);
      assert.strictEqual(out.todos, undefined);
      assert.strictEqual(out.client_todo_directive, undefined);
      assert.strictEqual(out.walkthrough_steps, undefined);
    } finally {
      tryRmSyncWithRetry(taskDir, { label: 'o5-exec' });
      tryRmSyncWithRetry(projDir, { label: 'o5-proj' });
    }
  }

  console.log('test_sdlc_contract_jsonl_concurrency: ALL TESTS PASSED ✓');
}

runSuite()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => {
    const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
    process.env = savedEnv;
    tryRmSyncWithRetry(home, { label: 'contract-home' });
    tryRmSyncWithRetry(workspace, { label: 'contract-ws' });
    tryRmSyncWithRetry(dbDir, { label: 'contract-db' });
  });
