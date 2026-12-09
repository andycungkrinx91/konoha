// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const {
  runMcpWorkflow,
  saveWorkflowStatus,
  workflowReviewApproved
} = require('../dist/src/mcp/workflow');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

async function runRemediationContractChecks() {
  const {
    REMEDIATION_STAGES,
    REMEDIATION_ORDER,
    REMEDIATION_INVARIANT,
    formatRemediationProtocol,
    assertRemediationOrder
  } = require('../dist/src/mcp/remediation_contract');
  const { buildDisciplineContract } = require('../dist/src/mcp/discipline_contract');
  const { runMcpAgent } = require('../dist/src/mcp/memory_reporting');
  const { getCanonicalAgentNames } = require('@konoha/kernel');

  const PROMPT_CEILING_BYTES = 8000;
  assert.deepStrictEqual([...REMEDIATION_ORDER], ['fixing-remediation', 'retest', 'rescan']);
  assert.strictEqual(assertRemediationOrder(REMEDIATION_ORDER), true);
  assert.throws(() => assertRemediationOrder([...REMEDIATION_ORDER].reverse()), /Remediation order drift/);
  assert.throws(() => assertRemediationOrder(['fixing-remediation', 'rescan']), /must carry 3 stages/);
  assert.throws(() => assertRemediationOrder([...REMEDIATION_ORDER, 'fixing-remediation']), /must carry 3 stages/);
  assert.throws(() => assertRemediationOrder(['fixing-remediation', 'rescan', 'retest']), /Remediation order drift/);

  const protocol = formatRemediationProtocol();
  const protocolBytes = Buffer.byteLength(protocol, 'utf8');
  let cursor = -1;
  for (const stage of REMEDIATION_STAGES) {
    const at = protocol.indexOf(stage.label);
    assert.ok(at > cursor, `protocol must list "${stage.label}" after the previous stage`);
    cursor = at;
  }
  assert.ok(protocolBytes > 0 && Buffer.byteLength(REMEDIATION_INVARIANT, 'utf8') > 0);

  const contract = buildDisciplineContract();
  assert.ok(contract.includes(protocol.trim().split('\n')[0]));
  for (const stage of REMEDIATION_STAGES) assert.ok(contract.includes(stage.label));
  assert.ok(contract.includes('Evidence over claims'));
  assert.ok(contract.includes('i-have-adhd Output Shaping'));

  const loopBytes = Buffer.byteLength(protocol, 'utf8');
  for (let budget = loopBytes + 1; budget <= 2400; budget += 25) {
    const trimmed = buildDisciplineContract({ maxBytes: budget });
    if (!trimmed) continue;
    for (const stage of REMEDIATION_STAGES) assert.ok(trimmed.includes(stage.label));
    assert.ok(Buffer.byteLength(trimmed, 'utf8') <= budget);
  }
  assert.strictEqual(buildDisciplineContract({ maxBytes: loopBytes - 1 }), '');

  const agents = getCanonicalAgentNames();
  for (const agent of agents) {
    const prompt = JSON.parse(runMcpAgent(agent, 'Fix the reported failing test', null, null)).instructions;
    const bytes = Buffer.byteLength(prompt, 'utf8');
    assert.ok(bytes <= PROMPT_CEILING_BYTES, `${agent} prompt is ${bytes} B, over ceiling`);
    for (const stage of REMEDIATION_STAGES) assert.ok(prompt.includes(stage.label));
    assert.ok(prompt.includes('Immutable Remediation Loop'));
    assert.ok(prompt.includes('Evidence over claims'));
  }
  console.log(`✓ Remediation contract verified across ${agents.length} agent prompts`);
}

async function runSdlcRemediationLoopChecks() {
  const sdlc = require('../dist/src/workflow/kage-reviewer/sdlc_manager');

  const cleanGate = sdlc.evaluateAntiSlopDeliveryGate({
    ai_slop_clean: true,
    ai_slop_findings: 0,
    findings: [],
    confidence: 99,
    scanned_at: new Date().toISOString(),
    scope: 'changed-files',
    files_scanned: 4
  });
  assert.strictEqual(cleanGate.pass, true);
  assert.strictEqual(cleanGate.findings.length, 0);
  assert.ok(cleanGate.scanned_at);

  const missingMetaGate = sdlc.evaluateAntiSlopDeliveryGate({
    ai_slop_clean: true, ai_slop_findings: 0, findings: [], confidence: 99
  });
  assert.strictEqual(missingMetaGate.pass, false);
  assert.ok(missingMetaGate.findings.some((f) => f.rule === 'R-SLOP-SCAN'));

  const dirtyGate = sdlc.evaluateAntiSlopDeliveryGate({
    ai_slop_clean: false,
    ai_slop_findings: 2,
    findings: [
      'Unnecessary markdown preamble and filler conversational prose',
      { rule: 'R-SLOP-2', description: 'Vague TODO comments left in production code' }
    ],
    confidence: 85
  });
  assert.strictEqual(dirtyGate.pass, false);
  assert.strictEqual(dirtyGate.findings.length, 2);
  assert.strictEqual(dirtyGate.findings[0].rule, 'R-SLOP-1');
  assert.ok(dirtyGate.findings[0].description.includes('preamble'));
  assert.strictEqual(dirtyGate.findings[1].rule, 'R-SLOP-2');

  const nullGate = sdlc.evaluateAntiSlopDeliveryGate(null);
  assert.strictEqual(nullGate.pass, false);
  assert.strictEqual(nullGate.findings[0].rule, 'R-00');

  const fixPrompt = sdlc.generateSlopFixTask(dirtyGate);
  assert.ok(fixPrompt.includes('Remediate the following anti-slop Delivery Gate findings:'));
  assert.ok(fixPrompt.includes('[R-SLOP-1]') && fixPrompt.includes('[R-SLOP-2]') && fixPrompt.includes('Ensure 0 AI slop findings'));

  const tmpWorkflowDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc_remediation_test_'));
  try {
    const initialStatus = {
      version: 1,
      phase: 'review',
      assigned_agent: 'kage',
      task_id: 'task-auth-impl',
      tasks: [{ id: 'task-auth-impl', agent: 'anbu', status: 'completed', validation: ['npm test exit 0'] }],
      completed_executors: ['task-auth-impl'],
      pending_executors: [],
      remediation_loop: true,
      slop_cycles: 0,
      current_dispatch: { id: 'dispatch-review-1', phase: 'review', agent: 'kage' },
      completed_dispatches: ['dispatch-review-1'],
      dispatch_results: { 'dispatch-review-1': 'Kage review submitted via report_from_agent' }
    };
    fs.writeFileSync(path.join(tmpWorkflowDir, 'status.json'), JSON.stringify(initialStatus, null, 2), 'utf8');
    fs.writeFileSync(path.join(tmpWorkflowDir, 'kage_review.json'), JSON.stringify({
      status: 'rejected',
      approved: false,
      confidence: 80,
      ai_slop_clean: false,
      ai_slop_findings: 1,
      findings: ['Overly verbose filler comments and simulated mock outputs detected'],
      validation: ['npm test exit 0']
    }, null, 2), 'utf8');

    const step1Res = JSON.parse(await runMcpWorkflow(tmpWorkflowDir));
    assert.strictEqual(step1Res.status, 'remediation');
    assert.strictEqual(step1Res.phase, 'execute');
    assert.strictEqual(step1Res.agent, 'anbu');
    assert.strictEqual(step1Res.slop_cycles, 1);
    assert.ok(step1Res.message.includes('Dispatched remediation task to Anbu (cycle 1)'));
    assert.ok(step1Res.task.includes('Overly verbose filler comments'));

    const updatedStatus = JSON.parse(fs.readFileSync(path.join(tmpWorkflowDir, 'status.json'), 'utf8'));
    assert.strictEqual(updatedStatus.slop_cycles, 1);
    assert.strictEqual(updatedStatus.phase, 'execute');
    assert.strictEqual(updatedStatus.assigned_agent, 'anbu');

    const tmpJoninDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdlc_jonin_remediation_'));
    try {
      const joninStatus = {
        version: 1,
        phase: 'review',
        assigned_agent: 'kage',
        task_id: 'task-ui-landing',
        tasks: [{ id: 'task-ui-landing', agent: 'jonin', status: 'completed', validation: ['pnpm run build exit 0'] }],
        completed_executors: ['task-ui-landing'],
        executed: {
          'task-ui-landing': { agent: 'jonin', task: 'Build landing page', result: 'UI done', validation: ['pnpm run build exit 0'] }
        },
        pending_executors: [],
        remediation_loop: true,
        slop_cycles: 0,
        current_dispatch: { id: 'dispatch-review-jonin-1', phase: 'review', agent: 'kage' },
        completed_dispatches: ['dispatch-review-jonin-1'],
        dispatch_results: { 'dispatch-review-jonin-1': 'Kage review submitted via report_from_agent' }
      };
      fs.writeFileSync(path.join(tmpJoninDir, 'status.json'), JSON.stringify(joninStatus, null, 2), 'utf8');
      fs.writeFileSync(path.join(tmpJoninDir, 'kage_review.json'), JSON.stringify({
        status: 'rejected',
        approved: false,
        confidence: 82,
        ai_slop_clean: false,
        ai_slop_findings: 1,
        findings: ['Generic AI purple gradients and boilerplate cards detected in Tailwind CSS components'],
        validation: ['pnpm run build exit 0']
      }, null, 2), 'utf8');

      const joninStepRes = JSON.parse(await runMcpWorkflow(tmpJoninDir));
      assert.strictEqual(joninStepRes.status, 'remediation');
      assert.strictEqual(joninStepRes.phase, 'execute');
      assert.strictEqual(joninStepRes.agent, 'jonin');
      assert.strictEqual(joninStepRes.slop_cycles, 1);
      assert.ok(joninStepRes.message.includes('Dispatched remediation task to Jonin (cycle 1)'));
      assert.ok(joninStepRes.task.includes('Generic AI purple gradients'));
    } finally {
      tryRmSyncWithRetry(tmpJoninDir, { label: 'jonin_remed' });
    }

    updatedStatus.slop_cycles = 7;
    updatedStatus.phase = 'review';
    updatedStatus.assigned_agent = 'kage';
    updatedStatus.pending_executors = [];
    updatedStatus.current_dispatch = { id: 'dispatch-review-cb', phase: 'review', agent: 'kage' };
    updatedStatus.completed_dispatches = ['dispatch-review-cb'];
    updatedStatus.dispatch_results = { 'dispatch-review-cb': 'Kage review submitted via report_from_agent' };
    fs.writeFileSync(path.join(tmpWorkflowDir, 'status.json'), JSON.stringify(updatedStatus, null, 2), 'utf8');

    const circuitBreakerRes = JSON.parse(await runMcpWorkflow(tmpWorkflowDir));
    assert.strictEqual(circuitBreakerRes.status, 'blocked');
    assert.strictEqual(circuitBreakerRes.phase, 'review');
    assert.strictEqual(circuitBreakerRes.slop_cycles, 8);
    assert.ok(circuitBreakerRes.message.includes('Delegation depth circuit breaker tripped (> 7 slop remediation cycles)'));

    const blockedStatus = JSON.parse(fs.readFileSync(path.join(tmpWorkflowDir, 'status.json'), 'utf8'));
    assert.strictEqual(blockedStatus.status, 'blocked');
    assert.strictEqual(blockedStatus.slop_cycles, 8);
    console.log('✓ SDLC Anbu/Jonin remediation loop & circuit breaker (>7 cycles) verified');
  } finally {
    tryRmSyncWithRetry(tmpWorkflowDir, { label: 'sdlc_remediation_loop' });
  }
}

async function run() {
  console.log('Running test_workflow_advisor_loop...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_advisor_test_'));

  try {
    // Verify workflowReviewApproved blocks when advisor_approved is false
    const passingTasks = [
      { id: 'task-1', agent: 'anbu', task: 'Implement backend service', status: 'completed', validation: ['test_pass'] }
    ];
    const statusWithAdvisorReject = {
      tasks: passingTasks,
      review: {
        approved: true,
        confidence: 100,
        ai_slop_clean: true,
        ai_slop_findings: 0,
        categories: { task: 100, evidence: 100, security: 100, regression: 100, slop: 100 },
        advisor_approved: false,
        advisor_feedback: 'Missing integration smoke test in /tmp isolation'
      }
    };

    assert.strictEqual(
      workflowReviewApproved(tmpDir, statusWithAdvisorReject),
      false,
      'workflowReviewApproved must return false when advisor_approved is false'
    );
    console.log('✓ workflowReviewApproved blocks on advisor rejection');

    // Verify routeWorkflow triggers remediation loop on advisor rejection
    const workflowStatus = {
      schema_version: 2,
      created_at: new Date().toISOString(),
      phase: 'review',
      assigned_agent: 'kage',
      current_dispatch: {
        id: 'dispatch-review-1',
        phase: 'review',
        agent: 'kage'
      },
      completed_dispatches: [],
      tasks: [
        { id: 'task-1', agent: 'anbu', task: 'Implement backend service', status: 'completed', validation: ['test_pass'] }
      ],
      executed: {
        'task-1': { agent: 'anbu', task: 'Implement backend service', result: 'done', validation: ['test_pass'] }
      },
      review: {
        approved: true,
        confidence: 100,
        ai_slop_clean: true,
        ai_slop_findings: 0,
        categories: { task: 100, evidence: 100, security: 100, regression: 100, slop: 100 },
        advisor_approved: false,
        advisor_feedback: 'Missing integration smoke test'
      }
    };

    saveWorkflowStatus(tmpDir, workflowStatus);
    { const { reportFromAgent } = require('../dist/src/mcp/memory_project_context'); reportFromAgent('kage', 'Kage review finished', 'completed', null, null, null, null, tmpDir, 'dispatch-review-1', ['review executed, exit 0']); }
    const routeResultRaw = runMcpWorkflow(tmpDir);
    const routeResult = JSON.parse(routeResultRaw);

    assert.strictEqual(routeResult.status, 'remediation', 'Route status must be remediation');
    assert.strictEqual(routeResult.phase, 'execute', 'Phase must revert to execute');
    assert.strictEqual(routeResult.gate, 'advisor', 'Gate must be identified as advisor');
    assert.strictEqual(routeResult.agent, 'anbu', 'Remediation agent must be anbu for backend feedback');
    assert.strictEqual(routeResult.advisor_cycles, 1, 'advisor_cycles must be 1');
    assert.ok(routeResult.task_id.startsWith('advisor-fix-1'), 'Task ID must be advisor-fix-1');
    assert.ok(routeResult.task.includes('Missing integration smoke test'), 'Task text must include advisor feedback');
    console.log('✓ runMcpWorkflow dispatches advisor remediation fix task to anbu');

    // Verify Jonin is selected when advisor feedback is UI-related
    const uiWorkflowStatus = {
      schema_version: 2,
      created_at: new Date().toISOString(),
      phase: 'review',
      assigned_agent: 'kage',
      current_dispatch: {
        id: 'dispatch-review-2',
        phase: 'review',
        agent: 'kage'
      },
      completed_dispatches: [],
      tasks: [
        { id: 'task-ui', agent: 'jonin', task: 'Build landing page', status: 'completed', validation: ['lint_clean'] }
      ],
      executed: {
        'task-ui': { agent: 'jonin', task: 'Build landing page', result: 'ui built', validation: ['lint_clean'] }
      },
      review: {
        approved: true,
        confidence: 100,
        ai_slop_clean: true,
        ai_slop_findings: 0,
        categories: { task: 100, evidence: 100, security: 100, regression: 100, slop: 100 },
        advisor_approved: false,
        advisor_feedback: 'Button contrast in dark mode does not meet WCAG AA standards'
      }
    };

    saveWorkflowStatus(tmpDir, uiWorkflowStatus);
    { const { reportFromAgent } = require('../dist/src/mcp/memory_project_context'); reportFromAgent('kage', 'Kage review finished', 'completed', null, null, null, null, tmpDir, 'dispatch-review-2', ['review executed, exit 0']); }
    const uiRouteResultRaw = runMcpWorkflow(tmpDir);
    const uiRouteResult = JSON.parse(uiRouteResultRaw);

    assert.strictEqual(uiRouteResult.status, 'remediation');
    assert.strictEqual(uiRouteResult.agent, 'jonin', 'Remediation agent must be jonin for UI contrast feedback');
    console.log('✓ runMcpWorkflow dispatches UI advisor remediation to jonin');

    // Verify approval after advisor remediation completes (must also carry recognized passing Akatsuki gate)
    const resolvedStatusNoAkatsuki = {
      tasks: [
        { id: 'task-1', agent: 'anbu', task: 'Implement backend service', status: 'completed', validation: ['test_pass'] },
        { id: 'advisor-fix-1', agent: 'anbu', task: 'Add integration test', status: 'completed', validation: ['smoke_pass'] }
      ],
      review: {
        approved: true,
        confidence: 100,
        ai_slop_clean: true,
        ai_slop_findings: 0,
        categories: { task: 100, evidence: 100, security: 100, regression: 100, slop: 100 },
        advisor_approved: true,
        advisor_feedback: 'All acceptance criteria and smoke tests verified'
      }
    };
    assert.strictEqual(
      workflowReviewApproved(tmpDir, resolvedStatusNoAkatsuki),
      false,
      'workflowReviewApproved must fail closed when akatsuki_gate is missing in fallback review'
    );
    const resolvedStatus = {
      ...resolvedStatusNoAkatsuki,
      akatsuki_gate: { gate: 'akatsuki_security', mode: 'blue', decision: 'passed', passed: true }
    };

    assert.strictEqual(
      workflowReviewApproved(tmpDir, resolvedStatus),
      true,
      'workflowReviewApproved must return true when advisor_approved is true and Akatsuki gate passed'
    );
    console.log('✓ workflowReviewApproved passes when advisor approves');

    // Verify circuit breaker blocks after 7 cycles
    const excessiveCyclesStatus = {
      schema_version: 2,
      created_at: new Date().toISOString(),
      phase: 'review',
      advisor_cycles: 7, // Next will be 8
      current_dispatch: { id: 'dispatch-review-overflow', phase: 'review', agent: 'kage' },
      completed_dispatches: [],
      tasks: passingTasks,
      executed: { 'task-1': { agent: 'anbu', task: 'test', result: 'ok', validation: ['test_pass'] } },
      review: {
        approved: true,
        confidence: 100,
        ai_slop_clean: true,
        ai_slop_findings: 0,
        categories: { task: 100, evidence: 100, security: 100, regression: 100, slop: 100 },
        advisor_approved: false,
        advisor_feedback: 'Persistent architectural blocker'
      }
    };

    saveWorkflowStatus(tmpDir, excessiveCyclesStatus);
    { const { reportFromAgent } = require('../dist/src/mcp/memory_project_context'); reportFromAgent('kage', 'Kage review finished', 'completed', null, null, null, null, tmpDir, 'dispatch-review-overflow', ['review executed, exit 0']); }
    const overflowResult = JSON.parse(runMcpWorkflow(tmpDir));
    assert.strictEqual(overflowResult.status, 'blocked', 'Circuit breaker must block when advisor_cycles > 7');
    assert.strictEqual(overflowResult.advisor_cycles, 8);
    console.log('✓ Circuit breaker trips and blocks after 7 advisor cycles');

    await runRemediationContractChecks();
    await runSdlcRemediationLoopChecks();

    console.log('\nAll test_workflow_advisor_loop tests passed cleanly!');
  } finally {
    tryRmSyncWithRetry(tmpDir, { label: 'workflow_advisor_loop' });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
