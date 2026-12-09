// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

import type * as httpType from 'node:http';
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { startWebServer } = require('../dist/src/web_server');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const sdlcManager = require('../dist/src/workflow/kage-reviewer/sdlc_manager');
const { dispatchWorkflowGraphAsync } = require('../dist/src/mcp/workflow_graph_dispatch');
const { loadWorkflowStatus } = require('../dist/src/mcp/workflow_common');
const { readPlanArtifact, PLAN_ARTIFACT_NAME } = require('../dist/src/mcp/gate_payload');
const { readContractJsonlRecords } = require('../dist/src/workflow/kage-reviewer/sdlc_contract_store');

interface HttpJsonResponse {
  status?: number;
  data: Record<string, any>;
}

function requestJson(
  options: httpType.RequestOptions,
  token: string,
  body: unknown = null
): Promise<HttpJsonResponse> {
  const headers: Record<string, string> = { Connection: 'close', ...(options.headers as Record<string, string> || {}) };
  if (token) headers['X-Konoha-Web-Token'] = token;
  if (body !== null && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  return new Promise((resolve, reject) => {
    const req = http.request({ agent: false, ...options, headers }, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let parsed: Record<string, any> = {};
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = { raw };
        }
        resolve({ status: res.statusCode, data: parsed });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(JSON.stringify(body));
    req.end();
  });
}

function parseMaybeJson(val: unknown): Record<string, any> {
  if (val && typeof val === 'object') return val as Record<string, any>;
  if (typeof val === 'string') return JSON.parse(val);
  throw new Error(`Expected object or JSON string, received ${typeof val}`);
}

function runCli(args: string[]): string {
  const cliEntry = path.resolve(__dirname, '..', 'dist', 'bin', 'cli.js');
  return execFileSync(process.execPath, [cliEntry, ...args], {
    env: { ...process.env, NO_COLOR: '1' },
    encoding: 'utf8',
    timeout: 30000
  });
}

async function runTests(): Promise<void> {
  const port = process.env.KONOHA_VISIBILITY_TEST_PORT
    ? parseInt(process.env.KONOHA_VISIBILITY_TEST_PORT, 10)
    : 14231;
  const srv = await startWebServer({ port, host: '127.0.0.1' });
  const token = srv.token;
  const base = { hostname: '127.0.0.1', port };
  const dirs: string[] = [];

  try {
    const projDir = fs.mkdtempSync(path.join(os.homedir(), '.konoha-vis-proj-'));
    dirs.push(projDir);

    const richPrompt = 'Implement full workflow visibility for plan, brief, and todo across REST API, sannin, and CLI.';

    // Gate 1 trigger via sannin workflow graph (canonical task_dir creation)
    const gate1Raw = await dispatchWorkflowGraphAsync('sannin', {
      prompt: richPrompt,
      project_path: projDir,
      client: 'antigravity'
    }, 'sannin');
    const gate1 = parseMaybeJson(gate1Raw);
    assert.strictEqual(gate1.status, 'awaiting_human', 'Initial multi-step prompt must stop at Gate 1');
    assert.strictEqual(gate1.gate, 'gate_1', 'Initial gate must be gate_1');
    const taskDir = String(gate1.task_dir || '');
    const taskId = String(gate1.task_id || '');
    assert.ok(taskDir && fs.existsSync(taskDir), 'sannin Gate 1 must initialize task_dir');
    assert.ok(taskId, 'sannin Gate 1 must assign task_id');
    dirs.push(taskDir);

    // Ensure SDLC DB row references task_dir (matching web UI & CLI lookup)
    const existingRow = sdlcManager.getTask(taskId);
    if (!existingRow) {
      sdlcManager.createTask({
        id: taskId,
        description: richPrompt,
        status: 'pending_plan_approval',
        project_path: projDir,
        evidence: { task_dir: taskDir }
      });
    } else {
      const prevEv = existingRow.evidence && typeof existingRow.evidence === 'object' ? existingRow.evidence : {};
      sdlcManager.updateTask(taskId, { evidence: { ...prevEv, task_dir: taskDir } });
    }

    const artifactPlan = String(readPlanArtifact(taskDir) || '').trim();
    assert.ok(artifactPlan.length > 0, 'contract.jsonl must store the full Gate 1 plan artifact');

    // Verify GET /api/v1/tasks/:id and GET /api/v1/sdlc/tasks/:id expose workflow before Gate 1 approval
    for (const endpoint of [`/api/v1/tasks/${taskId}`, `/api/v1/sdlc/tasks/${taskId}`]) {
      const res = await requestJson({ ...base, path: endpoint, method: 'GET' }, token);
      assert.strictEqual(res.status, 200, `${endpoint} must return 200`);
      assert.ok(res.data.gate && res.data.gate.gate === 'gate_1', `${endpoint} must expose live gate_1 before approval`);
      assert.ok(res.data.workflow && typeof res.data.workflow === 'object', `${endpoint} must expose workflow object`);
      assert.strictEqual(res.data.workflow.plan, artifactPlan, `${endpoint} must return uncompacted plan`);
      assert.ok(
        typeof res.data.workflow.plan_path === 'string' && res.data.workflow.plan_path.endsWith(PLAN_ARTIFACT_NAME),
        `${endpoint} must expose contract.jsonl plan_path`
      );
      assert.ok(Array.isArray(res.data.workflow.tasks), `${endpoint} must expose workflow.tasks array`);
    }
    console.log('✓ Gate 1 pre-approval GET /api/v1/tasks/:id and /api/v1/sdlc/tasks/:id expose workflow');

    // Approve Gate 1 via sannin -> briefNode & todoNode run and return spawn_pending with non-null brief
    const approvedRaw = await dispatchWorkflowGraphAsync('sannin', {
      prompt: richPrompt,
      project_path: projDir,
      task_dir: taskDir,
      choice: '1. Compact and approve',
      client: 'antigravity'
    }, 'sannin');
    const approved = parseMaybeJson(approvedRaw);
    assert.strictEqual(approved.status, 'spawn_pending', 'Approving Gate 1 must advance to execute/spawn_pending');
    assert.ok(approved.brief && typeof approved.brief === 'object', 'sannin post-approval response must include non-null brief');
    assert.ok(
      typeof approved.brief.objective === 'string' && approved.brief.objective.trim().length > 0,
      'sannin brief must contain non-empty objective'
    );
    assert.ok(
      typeof approved.brief.validation_criteria === 'string' && approved.brief.validation_criteria.length > 0,
      'sannin brief must contain validation_criteria'
    );

    // Check status.json compacted plan while contract.jsonl and SDLC evidence retain full visibility
    const stAfterApprove = loadWorkflowStatus(taskDir);
    assert.ok(stAfterApprove && stAfterApprove.brief, 'status.json must persist generated brief');
    assert.ok(Array.isArray(stAfterApprove.tasks) && stAfterApprove.tasks.length > 0, 'status.json must persist todos');

    const contractRecords = readContractJsonlRecords(taskDir);
    assert.ok(
      contractRecords.some((r: Record<string, unknown>) => r && r.record_type === 'brief' && r.brief),
      'contract.jsonl must append a persisted brief record'
    );

    const dbRowAfter = sdlcManager.getTask(taskId);
    assert.ok(dbRowAfter && dbRowAfter.evidence && dbRowAfter.evidence.brief, 'sdlc_tasks.evidence must persist brief');
    assert.ok(Array.isArray(dbRowAfter.evidence.tasks) && dbRowAfter.evidence.tasks.length > 0, 'sdlc_tasks.evidence must persist tasks');
    console.log('✓ sannin approval persists brief + tasks in status.json, contract.jsonl, and sdlc_tasks.evidence');

    // Verify GET endpoints STILL expose full workflow even when gate === null post-approval
    for (const endpoint of [`/api/v1/tasks/${taskId}`, `/api/v1/sdlc/tasks/${taskId}`]) {
      const res = await requestJson({ ...base, path: endpoint, method: 'GET' }, token);
      assert.strictEqual(res.status, 200, `${endpoint} post-approval must return 200`);
      assert.strictEqual(res.data.gate, null, `${endpoint} post-approval must have gate === null`);
      assert.ok(res.data.workflow && typeof res.data.workflow === 'object', `${endpoint} must still expose workflow when gate === null`);
      assert.strictEqual(res.data.workflow.plan, artifactPlan, `${endpoint} must recover full uncompacted plan from contract.jsonl`);
      assert.ok(res.data.workflow.brief && res.data.workflow.brief.objective, `${endpoint} must expose persisted brief`);
      assert.ok(Array.isArray(res.data.workflow.tasks) && res.data.workflow.tasks.length > 0, `${endpoint} must expose persisted tasks`);
    }
    console.log('✓ Post-approval (gate === null) REST endpoints expose full plan, brief, and todos');

    // Verify CLI commands: konoha task show|plan|brief|todo and konoha status
    const showOut = runCli(['task', 'show', taskId]);
    assert.ok(showOut.includes('Workflow Visibility:'), 'konoha task show must render Workflow Visibility section');
    assert.ok(showOut.includes('Brief:'), 'konoha task show must render Brief summary line');
    assert.ok(showOut.includes('Todos:'), 'konoha task show must render Todos summary line');

    const planOut = runCli(['task', 'plan', taskId]);
    assert.ok(planOut.includes('Task Plan:'), 'konoha task plan must render Task Plan header');
    assert.ok(planOut.includes(PLAN_ARTIFACT_NAME), 'konoha task plan must display contract.jsonl path');

    const briefOut = runCli(['task', 'brief', taskId]);
    assert.ok(briefOut.includes('Task Brief:'), 'konoha task brief must render Task Brief header');
    assert.ok(briefOut.includes('Objective:'), 'konoha task brief must display objective');
    assert.ok(briefOut.includes('Validation:'), 'konoha task brief must display validation criteria');

    const todoOut = runCli(['task', 'todo', taskId]);
    assert.ok(todoOut.includes('Task Todos:'), 'konoha task todo must render Task Todos header');
    assert.ok(todoOut.includes('@'), 'konoha task todo must display slice agent owners');

    const statusOut = runCli(['status']);
    assert.ok(
      statusOut.includes('Active Workflow Visibility (Plan / Brief / Todo):'),
      'konoha status must render Active Workflow Visibility section'
    );
    assert.ok(statusOut.includes(taskId), 'konoha status must list active task id with visibility flags');
    console.log('✓ CLI task show|plan|brief|todo and status workflow visibility verified');

    // Corrupt status.json or contract.jsonl must surface workflow_error instead of failing silently
    const corruptDir = fs.mkdtempSync(path.join(os.homedir(), '.konoha-vis-corrupt-'));
    dirs.push(corruptDir);
    fs.writeFileSync(path.join(corruptDir, 'status.json'), '{not-valid-json', 'utf8');
    fs.writeFileSync(path.join(corruptDir, 'contract.jsonl'), '{"broken": true\n', 'utf8');
    const corruptTaskId = 'task_vis_corrupt_001';
    sdlcManager.createTask({
      id: corruptTaskId,
      description: 'Corrupt artifact visibility check',
      status: 'pending_plan_approval',
      project_path: corruptDir,
      evidence: { task_dir: corruptDir }
    });
    for (const endpoint of [`/api/v1/tasks/${corruptTaskId}`, `/api/v1/sdlc/tasks/${corruptTaskId}`]) {
      const corruptRes = await requestJson({ ...base, path: endpoint, method: 'GET' }, token);
      assert.strictEqual(corruptRes.status, 200, `${endpoint} with corrupt state must return diagnostic payload`);
      assert.ok(
        typeof corruptRes.data.workflow_error === 'string' && corruptRes.data.workflow_error.includes('status.json'),
        `${endpoint} must surface workflow_error for corrupt status.json`
      );
      assert.ok(
        corruptRes.data.workflow_error.includes('contract.jsonl'),
        `${endpoint} must surface workflow_error for corrupt contract.jsonl`
      );
      assert.strictEqual(
        corruptRes.data.workflow?.workflow_error,
        corruptRes.data.workflow_error,
        `${endpoint} workflow object must mirror workflow_error`
      );
    }
    console.log('✓ Corrupt status.json and contract.jsonl surface workflow_error clearly');

    console.log('\nAll test_workflow_visibility_plan_brief_todo tests passed successfully!');
  } finally {
    await srv.instance.stop();
    for (const dir of dirs) {
      tryRmSyncWithRetry(dir, { label: 'workflow_visibility' });
    }
  }
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
