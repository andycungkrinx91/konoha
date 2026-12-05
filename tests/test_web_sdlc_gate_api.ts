// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

/**
 * The SDLC JSON API is what the web UI approves from. It must expose the same
 * Gate 1 plan and Gate 2 delivery evidence the MCP prompt carries, and it must
 * route approve / refine / reject through the gate appliers instead of flipping
 * a status column. Those two properties are asserted over real HTTP.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { startWebServer } = require('../dist/src/web_server');
const sdlcManager = require('../dist/src/workflow/kage-reviewer/sdlc_manager');

let token = '';

function request(options, body: unknown = null) {
  const headers = { ...(options.headers || {}) };
  if (options.auth !== false && token) headers['X-Konoha-Web-Token'] = token;
  return new Promise<{ status?: number; data: ReturnType<typeof JSON.parse> }>((resolve, reject) => {
    const req = http.request({ ...options, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let parsed: ReturnType<typeof JSON.parse> = data;
        try { parsed = JSON.parse(data); } catch (_) { /* non-JSON body stays a string */ }
        resolve({ status: res.statusCode, data: parsed });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(JSON.stringify(body));
    req.end();
  });
}

function writeStatus(dir, status) {
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify(status, null, 2), 'utf8');
}

async function run() {
  const port = process.env.KONOHA_SDLC_GATE_TEST_PORT
    ? parseInt(process.env.KONOHA_SDLC_GATE_TEST_PORT, 10)
    : 1418;
  const srv = await startWebServer({ port, host: '127.0.0.1' });
  token = srv.token;
  const base = { hostname: '127.0.0.1', port };
  const jsonHeaders = { 'Content-Type': 'application/json' };
  const dirs: unknown[] = [];

  try {
    const plan = '# Plan\n\n## Phase 1 Foundation\n- [anbu]: Fix the API\n\n## Risks\n- Coverage gap\n';
    const gate1Dir = fs.mkdtempSync(path.join(os.homedir(), '.konoha-gate-api-'));
    dirs.push(gate1Dir);
    writeStatus(gate1Dir, {
      schema_version: 2,
      task_id: 'task_gate_api_1',
      phase: 'plan_approval',
      hitl_gate: 'pending_plan_approval',
      plan,
      plan_approved: false,
      tasks: [{ id: 't1', agent: 'anbu', task: 'Fix the API', status: 'pending' }]
    });
    sdlcManager.createTask({
      id: 'task_gate_api_1',
      description: 'Gate API task',
      status: 'pending_plan_approval',
      project_path: gate1Dir
    });

    const detail = await request({ ...base, path: '/api/v1/sdlc/tasks/task_gate_api_1', method: 'GET', headers: jsonHeaders });
    assert.strictEqual(detail.status, 200, 'task detail must return 200');
    const gate = detail.data.gate;
    assert.ok(gate, 'a pending task must expose its gate');
    assert.strictEqual(gate.gate, 'gate_1', 'gate 1 must be identified');
    assert.strictEqual(gate.plan, plan, 'the API must return the plan content, not an empty string');
    assert.ok(gate.plan_path && path.isAbsolute(gate.plan_path), 'the API must return an absolute plan path');
    assert.deepStrictEqual(gate.plan_sections.map((s) => s.title), ['Plan', 'Phase 1 Foundation', 'Risks'], 'the API must return plan sections');
    assert.strictEqual(gate.plan_source, 'status');
    assert.strictEqual(gate.task_dir, fs.realpathSync(gate1Dir));
    assert.ok(gate.interactive_prompt && gate.interactive_prompt.plan, 'the interactive payload must carry the plan');
    console.log('✓ GET task exposes Gate 1 plan path, content and sections');

    // An empty body is not a verdict. Before this guard it fell through to the
    // legacy status flip and advanced the task without any human decision.
    const emptyGate1 = await request({
      ...base,
      path: '/api/v1/sdlc/tasks/task_gate_api_1/approve',
      method: 'POST',
      headers: jsonHeaders
    }, {});
    assert.strictEqual(emptyGate1.status, 409, 'an empty body must not resolve a pending Gate 1');
    assert.ok(emptyGate1.data.error, 'the refusal must explain itself');
    const g1AfterEmpty = await request({ ...base, path: '/api/v1/sdlc/tasks/task_gate_api_1', method: 'GET', headers: jsonHeaders });
    assert.strictEqual(g1AfterEmpty.data.task.status, 'pending_plan_approval', 'Gate 1 must stay pending after an empty body');
    assert.strictEqual(g1AfterEmpty.data.gate.gate, 'gate_1', 'the gate must still be exposed');

    const legacyStatus = await request({
      ...base,
      path: '/api/v1/sdlc/tasks/task_gate_api_1/approve',
      method: 'POST',
      headers: jsonHeaders
    }, { status: 'completed' });
    assert.strictEqual(legacyStatus.status, 409, 'a bare status write must not override a pending gate');
    const g1AfterLegacy = await request({ ...base, path: '/api/v1/sdlc/tasks/task_gate_api_1', method: 'GET', headers: jsonHeaders });
    assert.strictEqual(g1AfterLegacy.data.task.status, 'pending_plan_approval', 'the gate must survive a legacy status write');
    console.log('✓ an empty or status-only body cannot bypass Gate 1');

    const wrongGate = await request({
      ...base,
      path: '/api/v1/sdlc/tasks/task_gate_api_1/approve',
      method: 'POST',
      headers: jsonHeaders
    }, { action: 'remediation', refinement: 'nope' });
    assert.strictEqual(wrongGate.status, 409, 'a Gate 2 action sent to Gate 1 must be refused');
    assert.ok(wrongGate.data.error, 'refusal must explain itself');
    console.log('✓ a mismatched gate action is refused with 409');

    const refine = await request({
      ...base,
      path: '/api/v1/sdlc/tasks/task_gate_api_1/approve',
      method: 'POST',
      headers: jsonHeaders
    }, { action: 'refine', refinement: 'Use Postgres instead of SQLite' });
    assert.strictEqual(refine.status, 200, 'Gate 1 refine must return 200');
    assert.strictEqual(refine.data.gate_result.next_phase, 'plan', 'refine must send the task back to plan');
    assert.strictEqual(refine.data.gate_result.approved, false);
    assert.strictEqual(refine.data.task.status, 'pending_plan_approval');
    const refinedStatus = JSON.parse(fs.readFileSync(path.join(gate1Dir, 'status.json'), 'utf8'));
    assert.strictEqual(refinedStatus.plan_refinement, 'Use Postgres instead of SQLite', 'refinement text must reach workflow state');
    assert.strictEqual(refinedStatus.assigned_agent, 'kage', 'refine must reassign the plan to Kage');
    assert.strictEqual(refinedStatus.hitl_gate, null, 'a rejected plan closes the gate until Kage regenerates one');
    console.log('✓ Gate 1 refine routes feedback into workflow state');

    // Kage regenerates the plan and raises Gate 1 again; approving that gate is the
    // advance path under test.
    writeStatus(gate1Dir, {
      schema_version: 2,
      task_id: 'task_gate_api_1',
      phase: 'plan_approval',
      hitl_gate: 'pending_plan_approval',
      plan: '# Plan\n\n## Phase 1\n- [anbu]: Fix the API with Postgres\n',
      plan_approved: false,
      tasks: [{ id: 't1', agent: 'anbu', task: 'Fix the API with Postgres', status: 'pending' }]
    });

    const approve = await request({
      ...base,
      path: '/api/v1/sdlc/tasks/task_gate_api_1/approve',
      method: 'POST',
      headers: jsonHeaders
    }, { action: 'approve' });
    assert.strictEqual(approve.status, 200, 'Gate 1 approve must return 200');
    assert.strictEqual(approve.data.gate_result.next_phase, 'execute', 'approve must advance to execute');
    assert.strictEqual(approve.data.gate_result.approved, true);
    assert.strictEqual(approve.data.task.status, 'in_progress');
    assert.strictEqual(approve.data.gate, null, 'an approved task has no pending gate');
    const approvedStatus = JSON.parse(fs.readFileSync(path.join(gate1Dir, 'status.json'), 'utf8'));
    assert.strictEqual(approvedStatus.plan_approved, true, 'approval must be persisted, not only returned');
    console.log('✓ Gate 1 approve persists the verdict and advances the phase');

    const gate2Dir = fs.mkdtempSync(path.join(os.homedir(), '.konoha-gate-api-'));
    dirs.push(gate2Dir);
    writeStatus(gate2Dir, {
      schema_version: 2,
      task_id: 'task_gate_api_2',
      phase: 'synthesize',
      hitl_gate: 'pending_human_signoff',
      confidence: 97,
      report: '/reports/final_report.md',
      review: { approved: false, reason: 'Coverage below target', findings: ['Checkout handler untested'] },
      tasks: [
        { id: 't1', agent: 'anbu', task: 'Build checkout API', status: 'completed', result: 'Added POST /checkout', files_modified: ['src/api/checkout.js'], validation: ['node tests/test_checkout.js exit 0'] },
        { id: 't2', agent: 'jonin', task: 'Build checkout form', status: 'completed', result: 'Added CheckoutForm', files_modified: ['src/ui/CheckoutForm.svelte'] }
      ]
    });
    sdlcManager.createTask({
      id: 'task_gate_api_2',
      description: 'Gate API delivery',
      status: 'pending_human_signoff',
      project_path: gate2Dir
    });

    const signoffView = await request({ ...base, path: '/api/v1/sdlc/tasks/task_gate_api_2', method: 'GET', headers: jsonHeaders });
    const gate2 = signoffView.data.gate;
    assert.ok(gate2, 'a sign-off task must expose its gate');
    assert.strictEqual(gate2.gate, 'gate_2');
    assert.deepStrictEqual(gate2.completed_work.map((w) => w.id), ['t1', 't2'], 'Gate 2 must summarize completed work');
    assert.deepStrictEqual(gate2.modified_files, ['src/api/checkout.js', 'src/ui/CheckoutForm.svelte']);
    assert.deepStrictEqual(gate2.validation_evidence[0].checks, ['node tests/test_checkout.js exit 0'], 'Gate 2 must expose validation evidence');
    assert.ok(gate2.risks.some((r) => r.includes('Checkout handler untested')), 'Gate 2 must expose review findings as risks');
    assert.ok(gate2.risks.some((r) => r.includes('t2')), 'Gate 2 must flag missing validation evidence');
    assert.strictEqual(gate2.confidence, 97);
    assert.strictEqual(gate2.report_path, '/reports/final_report.md');
    console.log('✓ GET task exposes Gate 2 work summary, evidence and risks');

    // The same bypass on Gate 2 would mark an unsigned delivery completed.
    const emptyGate2 = await request({
      ...base,
      path: '/api/v1/sdlc/tasks/task_gate_api_2/approve',
      method: 'POST',
      headers: jsonHeaders
    }, {});
    assert.strictEqual(emptyGate2.status, 409, 'an empty body must not sign off a delivery');
    const g2AfterEmpty = await request({ ...base, path: '/api/v1/sdlc/tasks/task_gate_api_2', method: 'GET', headers: jsonHeaders });
    assert.strictEqual(g2AfterEmpty.data.task.status, 'pending_human_signoff', 'Gate 2 must stay pending after an empty body');
    assert.strictEqual(g2AfterEmpty.data.gate.gate, 'gate_2', 'the sign-off gate must still be exposed');
    const g2Status = JSON.parse(fs.readFileSync(path.join(gate2Dir, 'status.json'), 'utf8'));
    assert.ok(!g2Status.human_signed_off, 'human_signed_off must not be set by an empty body');

    // A gate-pending caller may still try the legacy status write to force the
    // delivery through. It must be refused while the sign-off gate is open.
    const legacyGate2 = await request({
      ...base,
      path: '/api/v1/sdlc/tasks/task_gate_api_2/approve',
      method: 'POST',
      headers: jsonHeaders
    }, { status: 'completed' });
    assert.strictEqual(legacyGate2.status, 409, 'a bare status write must not override Gate 2');
    const g2AfterLegacy = await request({ ...base, path: '/api/v1/sdlc/tasks/task_gate_api_2', method: 'GET', headers: jsonHeaders });
    assert.strictEqual(g2AfterLegacy.data.task.status, 'pending_human_signoff', 'Gate 2 must survive a legacy status write');
    assert.strictEqual(g2AfterLegacy.data.gate.gate, 'gate_2', 'the sign-off gate must still be exposed');
    const g2StatusAfterLegacy = JSON.parse(fs.readFileSync(path.join(gate2Dir, 'status.json'), 'utf8'));
    assert.ok(!g2StatusAfterLegacy.human_signed_off, 'human_signed_off must remain false after a status-only write');
    console.log('✓ an empty or status-only body cannot sign off Gate 2');

    const signOff = await request({
      ...base,
      path: '/api/v1/sdlc/tasks/task_gate_api_2/approve',
      method: 'POST',
      headers: jsonHeaders
    }, { action: 'sign_off' });
    assert.strictEqual(signOff.status, 200, 'Gate 2 sign-off must return 200');
    assert.strictEqual(signOff.data.gate_result.next_phase, 'done');
    assert.strictEqual(signOff.data.task.status, 'completed');
    const signedStatus = JSON.parse(fs.readFileSync(path.join(gate2Dir, 'status.json'), 'utf8'));
    assert.strictEqual(signedStatus.human_signed_off, true, 'sign-off must be persisted');
    console.log('✓ Gate 2 sign-off completes the task');

    // A task whose project_path is an ordinary project (no status.json) keeps the
    // legacy approve behaviour, so existing UI callers do not break.
    const plainDir = fs.mkdtempSync(path.join(os.homedir(), '.konoha-gate-api-plain-'));
    dirs.push(plainDir);
    sdlcManager.createTask({ id: 'task_plain_api', description: 'Plain', status: 'pending_plan_approval', project_path: plainDir });
    const plainDetail = await request({ ...base, path: '/api/v1/sdlc/tasks/task_plain_api', method: 'GET', headers: jsonHeaders });
    assert.strictEqual(plainDetail.data.gate, null, 'a task without workflow state must not invent a gate');
    const plainApprove = await request({ ...base, path: '/api/v1/sdlc/tasks/task_plain_api/approve', method: 'POST', headers: jsonHeaders }, {});
    assert.strictEqual(plainApprove.status, 200, 'legacy approve must still work');
    assert.strictEqual(plainApprove.data.task.status, 'in_progress');
    console.log('✓ legacy approve without a gate is unchanged');

    console.log('\nAll test_web_sdlc_gate_api tests passed successfully!');
  } finally {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    await srv.instance.stop();
  }
}

run().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});