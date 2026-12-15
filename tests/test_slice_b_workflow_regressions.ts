#!/usr/bin/env node
require('./helpers/isolate_db.ts');
'use strict';

/**
 * Regression suite for Slice B workflow, LangGraph, HITL, worktree, and client
 * normalization bugs (#1 through #12).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const REPO = path.resolve(__dirname, '..');
const { ensureCompiledGate1Plan } = require(path.join(REPO, 'dist', 'src', 'mcp', 'gate1_plan_compiler.js'));
const { workflowParseTasks, saveWorkflowStatus, loadWorkflowStatus } = require(path.join(REPO, 'dist', 'src', 'mcp', 'workflow_common.js'));
const { parseGateChoice, applyGate1Choice, applyGate2Choice } = require(path.join(REPO, 'dist', 'src', 'mcp', 'workflow_gates.js'));
const { workflowReviewApproved } = require(path.join(REPO, 'dist', 'src', 'mcp', 'workflow_dispatch.js'));
const worktree = require(path.join(REPO, 'dist', 'src', 'mcp', 'worktree_isolation.js'));
const picker = require(path.join(REPO, 'dist', 'src', 'mcp', 'hitl_picker.js'));
const todoSync = require(path.join(REPO, 'dist', 'src', 'mcp', 'todo_walkthrough_sync.js'));
const { KonohaWorkflowState } = require(path.join(REPO, 'dist', 'src', 'mcp', 'langgraph', 'state.js'));
const { getWorkflowGraph } = require(path.join(REPO, 'dist', 'src', 'mcp', 'langgraph', 'index.js'));
const { todoNode } = require(path.join(REPO, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'todo.js'));
const { dispatchNode } = require(path.join(REPO, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'dispatch.js'));
const { executeNode } = require(path.join(REPO, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'execute.js'));
const { reviewNode } = require(path.join(REPO, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'review.js'));
const { remediateNode } = require(path.join(REPO, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'remediate.js'));
const { sanninWorkflowInit } = require(path.join(REPO, 'dist', 'src', 'mcp', 'workflow.js'));
const { enqueueAdvisorSteer } = require(path.join(REPO, 'dist', 'src', 'workflow', 'kage-reviewer', 'advisor_steering.js'));
const { MemorySaver } = require('@langchain/langgraph');

function mkTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Bug #1: ensureCompiledGate1Plan & applyGate1Choice hydrate status.plan and tasks from user PLAN.md', () => {
  const root = mkTmp('konoha-b1-');
  const proj = path.join(root, 'proj');
  const taskDir = path.join(root, 'task');
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(taskDir, { recursive: true });

  const userPlan = [
    '# Custom Plan',
    '',
    '## Tasks & TODOs',
    '- [ ] **t1** (`@genin`): Inspect auth router',
    '- [ ] **t2** (`@anbu`): Patch token expiry bug',
    '',
    '## Verification & Acceptance Criteria',
    '- [ ] All unit tests pass'
  ].join('\n');
  fs.writeFileSync(path.join(proj, 'PLAN.md'), userPlan, 'utf8');

  // With an active prompt, an unmarked PLAN.md must NOT hijack Gate 1 or be overwritten on disk.
  const promptStatus: Record<string, any> = {
    task_id: 'b1_prompt_guard',
    prompt: 'Fix token expiry bug',
    project_path: proj,
    tasks: [{ id: 'task_1', agent: 'anbu', task: 'Fix token expiry bug', status: 'pending' }]
  };
  const compiled = ensureCompiledGate1Plan(promptStatus, taskDir, proj, { prompt: promptStatus.prompt });
  assert.ok(typeof compiled === 'string' && !compiled.includes('Inspect auth router'), 'Unmarked PLAN.md must not hijack an active prompt');
  assert.equal(fs.readFileSync(path.join(proj, 'PLAN.md'), 'utf8'), userPlan, 'User-authored PLAN.md must not be overwritten');

  // Without an active prompt, Gate 1 still hydrates status.plan and tasks from user-authored PLAN.md.
  const status: Record<string, any> = {
    task_id: 'b1_hydrate',
    project_path: proj,
    tasks: []
  };
  const ret = ensureCompiledGate1Plan(status, taskDir, proj);
  assert.equal(ret, null, 'User-authored PLAN.md must not be overwritten');
  assert.equal(status.plan, userPlan, 'status.plan must be hydrated from user-authored PLAN.md when no prompt overrides it');
  assert.equal(status.tasks.length, 2, '1-stub task must be replaced with parsed tasks from PLAN.md');
  assert.equal(status.tasks[0].id, 't1');
  assert.equal(status.tasks[0].agent, 'genin');
  assert.equal(status.tasks[1].id, 't2');
  assert.equal(status.tasks[1].agent, 'anbu');

  // applyGate1Choice must hydrate empty status.plan from resolveGate1Plan before compaction when no prompt overrides it.
  const approveStatus: Record<string, any> = {
    task_id: 'b1_approve',
    project_path: proj,
    plan: '',
    tasks: status.tasks
  };
  const g1 = applyGate1Choice(parseGateChoice('1. Compact and approve'), approveStatus, taskDir, { updateTask: () => ({}) });
  assert.equal(g1.ok, true);
  assert.equal(g1.approved, true);
  assert.ok(typeof approveStatus.plan === 'string' && approveStatus.plan.includes('Patch token expiry bug'), 'applyGate1Choice must hydrate status.plan before compaction');
  assert.ok((g1.compaction?.bytes_before as number) > 50, 'compaction must measure hydrated plan bytes');

  rmSyncWithRetry(root, { recursive: true, force: true });
});

test('Bug #2: state declares steer channels & dispatchNode marks status.advisor_steers delivered', async () => {
  assert.ok('pending_advisor_steers' in KonohaWorkflowState.spec, 'KonohaWorkflowState must declare pending_advisor_steers');
  assert.ok('steering_directive' in KonohaWorkflowState.spec, 'KonohaWorkflowState must declare steering_directive');

  const taskDir = mkTmp('konoha-b2-');
  const status: Record<string, any> = {
    task_id: 'b2_steer',
    phase: 'execute',
    client: 'antigravity',
    project_path: taskDir,
    tasks: [{ id: 'slice_1', agent: 'anbu', task: 'Fix handler', status: 'pending' }],
    advisor_steers: []
  };
  const steer = enqueueAdvisorSteer({
    taskDir,
    client: 'antigravity',
    targetAgent: 'anbu',
    taskId: 'slice_1',
    violations: [{ type: 'plan_drift', detail: 'Stay on handler.ts' }],
    directive: '[ADVISOR STEER] Stay strictly on handler.ts',
    workflowStatus: status
  });
  assert.equal(status.advisor_steers.length, 1);
  assert.equal(status.advisor_steers[0].status, 'pending');
  saveWorkflowStatus(taskDir, status);

  await dispatchNode({ taskDir, status, client: 'antigravity', prompt: 'Fix handler' });
  const saved = loadWorkflowStatus(taskDir);
  const matching = (saved.advisor_steers as Array<Record<string, any>>).find((s) => s.id === steer.id);
  assert.equal(matching?.status, 'delivered', 'dispatchNode must mark delivered steers on status.advisor_steers');

  rmSyncWithRetry(taskDir, { recursive: true, force: true });
});

test('Bug #3: workflowParseTasks parses checkbox formats & todoNode replaces 1-stub task', async () => {
  const md = [
    '# Plan',
    '## Tasks & TODOs',
    '- [ ] **t_one** (`@jonin`): Build glass card',
    '- [x] (@anbu): Wire API route',
    '- [/] @akatsuki: Audit CSP headers',
    '- [ ] Add smoke test parallel_group:pg1',
    '## Verification & Acceptance Criteria',
    '- [ ] Must not be parsed as a task'
  ].join('\n');
  const parsed = workflowParseTasks(md);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].id, 't_one');
  assert.equal(parsed[0].agent, 'jonin');
  assert.equal(parsed[0].status, 'pending');
  assert.equal(parsed[1].agent, 'anbu');
  assert.equal(parsed[1].status, 'completed');
  assert.equal(parsed[2].agent, 'akatsuki');
  assert.equal(parsed[2].status, 'in_progress');
  assert.equal(parsed[3].agent, 'anbu');
  assert.equal(parsed[3].parallel_group, 'pg1');

  const taskDir = mkTmp('konoha-b3-');
  const prompt = 'Build glass card and wire API';
  saveWorkflowStatus(taskDir, {
    task_id: 'b3_todo',
    phase: 'todo',
    prompt,
    plan: md,
    tasks: [{ id: 'task_1', agent: 'anbu', task: prompt, status: 'pending' }]
  });
  const res = await todoNode({ taskDir, prompt, client: 'antigravity' });
  assert.equal((res.todos as unknown[]).length, 4, 'todoNode must replace 1-stub task with parsed tasks from plan');

  rmSyncWithRetry(taskDir, { recursive: true, force: true });
});

test('Bug #4: mergeBackParallelGroup retry stays failed & buildWorktreeDirective never prints undefined', () => {
  const status: Record<string, any> = {
    active_parallel_group: 'pg_retry',
    active_parallel_group_order: ['t1', 't2'],
    tasks: [
      { id: 't1', parallel_group: 'pg_retry', dispatch_id: 'd1', status: 'completed' },
      { id: 't2', parallel_group: 'pg_retry', dispatch_id: 'd2', status: 'completed' }
    ],
    worktree_isolations: {
      d1: { enabled: true, fallback: false, status: 'failed', last_reason: 'syntax_gate_failed', repo_root: '/tmp/r', branch: 'konoha/anbu-d1' },
      d2: { enabled: true, fallback: false, status: 'merged', repo_root: '/tmp/r', branch: 'konoha/jonin-d2' }
    }
  };
  const retryMerge = worktree.mergeBackParallelGroup({ status, groupName: 'pg_retry' });
  assert.equal(retryMerge.ok, false, 'Retry on a previously failed worktree must remain ok=false');
  assert.equal(retryMerge.reason, 'merge_back_failed');
  assert.ok(retryMerge.failed.some((r: Record<string, any>) => r.task_id === 't1'));

  const minimalDirective = worktree.buildWorktreeDirective({ worktree_path: '/tmp/wt-minimal' });
  assert.ok(minimalDirective.includes('/tmp/wt-minimal'));
  assert.equal(minimalDirective.includes('undefined'), false, 'buildWorktreeDirective must never render literal "undefined"');
});

test('Bug #5: parseGateChoice fails closed on negation & Gate 2 numeric 2 + 7-cycle block halts reviewNode', async () => {
  const customNeg = parseGateChoice('Input your own choice: do NOT compact and approve, use Postgres');
  assert.equal(customNeg.action, 'custom');
  assert.equal(customNeg.refinement, 'do NOT compact and approve, use Postgres');

  assert.equal(parseGateChoice('Do not compact and approve').action, 'custom');
  assert.equal(parseGateChoice('1. Do not approve this plan').action, 'custom');
  assert.equal(parseGateChoice('1. Compact and approve').action, 'approve');
  assert.equal(parseGateChoice('1').action, 'approve');

  const taskDir = mkTmp('konoha-b5-');
  const g2NumStatus: Record<string, any> = {
    task_id: 'b5_num2',
    phase: 'review',
    hitl_gate: 'pending_human_signoff',
    advisor_cycles: 0,
    tasks: [{ id: 't1', agent: 'anbu', task: 'Work', status: 'completed' }]
  };
  const num2Res = applyGate2Choice(parseGateChoice('2'), g2NumStatus, taskDir, { updateTask: () => ({}) });
  assert.equal(num2Res.ok, true);
  assert.equal(num2Res.remediation, true, 'Gate 2 numeric "2" must route to remediation');

  // 7-cycle cap must return blocked and cause reviewNode to halt at node_error
  const capDir = mkTmp('konoha-b5-cap-');
  saveWorkflowStatus(capDir, {
    task_id: 'b5_cap',
    phase: 'review',
    hitl_gate: 'pending_human_signoff',
    advisor_cycles: 7,
    confidence: 100,
    ai_slop_clean: true,
    ai_slop_findings: 0,
    akatsuki_gate: { gate: 'akatsuki_security', mode: 'blue', decision: 'passed', passed: true },
    tasks: [{ id: 't1', agent: 'anbu', task: 'Work', status: 'completed' }]
  });
  const revRes = await reviewNode({
    taskDir: capDir,
    projectPath: capDir,
    hitlStage: 'gate2',
    hitlChoice: '2'
  });
  assert.equal(revRes.phase, 'error');
  assert.equal(revRes.circuitOpen, true);
  assert.equal(revRes.gateVerdict, 'circuit_open');
  assert.ok(String(revRes.error || '').includes('7 cycles'));

  rmSyncWithRetry(taskDir, { recursive: true, force: true });
  rmSyncWithRetry(capDir, { recursive: true, force: true });
});

test('Bug #6: remediateNode enqueues a concrete pending remediation task when 0 tasks were reset', async () => {
  const taskDir = mkTmp('konoha-b6-');
  saveWorkflowStatus(taskDir, {
    task_id: 'b6_rem',
    phase: 'review',
    selected_agent: 'jonin',
    slop_cycles: 0,
    remediation_reason: 'jonin_ui_gate_failed',
    ai_slop_findings: 2,
    tasks: [{ id: 'task_1', agent: 'jonin', task: 'Build UI', status: 'completed' }]
  });
  const res = await remediateNode({ taskDir, threadId: 'b6-thread' });
  const st = res.status as Record<string, any>;
  const remTask = st.tasks.find((t: Record<string, any>) => t.id === 'remediation_1');
  assert.ok(remTask, 'remediateNode must enqueue remediation_1 when 0 tasks were reset');
  assert.equal(remTask.status, 'pending');
  assert.equal(remTask.agent, 'jonin');
  assert.ok(remTask.task.includes('jonin_ui_gate_failed'));

  rmSyncWithRetry(taskDir, { recursive: true, force: true });
});

test('Bug #7: sanninWorkflowInit preserves checkpointed fields when omitted on resume', async () => {
  const taskDir = mkTmp('konoha-b7-');
  const threadId = `b7-resume-${Date.now()}`;
  const initRes = await sanninWorkflowInit(taskDir, {
    prompt: 'Design secure webhook signature verifier with replay cache',
    projectPath: taskDir,
    tokenBudget: 16384,
    threadId,
    client: 'claudecode',
    sessionId: 'sess-b7'
  }) as Record<string, any>;
  assert.equal(initRes.hitlPending, true);

  const resumed = await sanninWorkflowInit(taskDir, {
    threadId,
    choice: '1. Compact and approve'
  }) as Record<string, any>;
  assert.equal(resumed.prompt, 'Design secure webhook signature verifier with replay cache', 'Checkpointed prompt must survive resume');
  assert.equal(resumed.tokenBudget, 16384, 'Checkpointed tokenBudget must survive resume');
  assert.equal(resumed.client, 'claudecode', 'Checkpointed client must survive resume');
  assert.equal(resumed.sessionId, 'sess-b7', 'Checkpointed sessionId must survive resume');

  rmSyncWithRetry(taskDir, { recursive: true, force: true });
});

test('Bug #8: executeNode document phase does not fabricate a fake report & transitions cleanly', async () => {
  const taskDir = mkTmp('konoha-b8-');
  saveWorkflowStatus(taskDir, {
    task_id: 'b8_doc',
    phase: 'execute',
    report: '',
    tasks: [{ id: 't1', agent: 'anbu', task: 'Fix bug', status: 'completed' }]
  });
  const pass1 = await executeNode({ taskDir, projectPath: taskDir }, {}) as Record<string, any>;
  assert.equal(pass1.phase, 'document');
  assert.equal((pass1.status as Record<string, any>).report, '', 'executeNode must not fabricate a fake report when entering document phase');

  // Entering executeNode in document phase reaches the document branch and advances to review
  const pass2 = await executeNode({ taskDir, projectPath: taskDir }, {}) as Record<string, any>;
  assert.equal(pass2.phase, 'review');
  assert.equal((pass2.status as Record<string, any>).assigned_agent, 'kage');
  assert.notEqual(
    (pass2.status as Record<string, any>).report,
    'Documentation synthesized according to Tokubetsu-Jonin engineering standard.'
  );

  rmSyncWithRetry(taskDir, { recursive: true, force: true });
});

test('Bug #9: workflowReviewApproved fails closed on skip_akatsuki_blue_mode and malformed/missing akatsuki_gate', () => {
  const taskDir = mkTmp('konoha-b9-');
  const base: Record<string, any> = {
    tasks: [{ id: 't1', agent: 'anbu', task: 'Work', status: 'completed', validation: ['node --test exited 0'] }],
    review: { approved: true, confidence: 100, ai_slop_clean: true, ai_slop_findings: 0, advisor_approved: true }
  };
  assert.equal(workflowReviewApproved(taskDir, { ...base }), false, 'Missing akatsuki_gate must fail closed');
  assert.equal(workflowReviewApproved(taskDir, { ...base, akatsuki_gate: {} }), false, 'Empty akatsuki_gate must fail closed');
  assert.equal(workflowReviewApproved(taskDir, { ...base, akatsuki_gate: { decision: 'weird', passed: true } }), false, 'Unrecognized decision must fail closed');
  assert.equal(
    workflowReviewApproved(taskDir, { ...base, skip_akatsuki_blue_mode: true, akatsuki_gate: { decision: 'passed', passed: true } }),
    false,
    'skip_akatsuki_blue_mode=true must fail closed'
  );
  assert.equal(
    workflowReviewApproved(taskDir, { ...base, akatsuki_gate: { decision: 'passed', passed: true } }),
    true,
    'Recognized passing akatsuki_gate must pass'
  );
  assert.equal(
    workflowReviewApproved(taskDir, { ...base, akatsuki_gate: { decision: 'not_applicable', passed: true } }),
    true,
    'Recognized not_applicable akatsuki_gate must pass'
  );
  rmSyncWithRetry(taskDir, { recursive: true, force: true });
});

test('Bug #10: getWorkflowGraph keys cache by DB_PATH and rebuilds for explicit checkpointer', () => {
  const dbMod = require(path.join(REPO, 'dist', 'src', 'db.js'));
  const origDbPath = dbMod.DB_PATH;
  try {
    const g1 = getWorkflowGraph();
    const g2 = getWorkflowGraph();
    assert.strictEqual(g1, g2, 'Same DB_PATH should reuse cached graph');

    const gCustom = getWorkflowGraph({ checkpointer: new MemorySaver() });
    assert.notStrictEqual(gCustom, g1, 'Explicit checkpointer must build a fresh graph');

    dbMod.DB_PATH = `${origDbPath}.alt`;
    const gAlt = getWorkflowGraph();
    assert.notStrictEqual(gAlt, g1, 'Changed DB_PATH must invalidate cached graph');
  } finally {
    dbMod.DB_PATH = origDbPath;
    getWorkflowGraph({ fresh: true });
  }
});

test('Bug #11 & #12: hitl_picker and todo_walkthrough_sync normalize aliases, add gemini, and support update_steps', () => {
  for (const alias of ['claude', 'claudecode', 'claude-code']) {
    const b = picker.resolvePickerBinding(alias);
    assert.equal(b.transport, 'native_tool', `${alias} must use native_tool`);
    assert.equal(b.tool, 'AskUserQuestion', `${alias} must bind AskUserQuestion`);
  }
  assert.equal(picker.resolvePickerBinding('oh-my-pi').tool, 'ask');
  for (const agy of ['antigravity-cli', 'antigravity-ide', 'agy']) {
    const b = picker.resolvePickerBinding(agy);
    assert.equal(b.transport, 'native_tool');
    assert.equal(b.tool, 'ask_question');
  }
  for (const chatClient of ['command-code', 'pi-dev', 'pi.dev', 'gemini-cli', 'gemini']) {
    assert.equal(picker.resolvePickerBinding(chatClient).transport, 'chat_choice', `${chatClient} must resolve to chat_choice`);
  }

  assert.ok(Object.hasOwn(todoSync.CLIENT_TODO_TOOLS, 'gemini'), 'CLIENT_TODO_TOOLS must include gemini');
  const sampleTodos = [{ id: 's1', content: 'Fix bug', status: 'in_progress', agent: 'anbu' }];
  const sampleWalk = [{ step: 1, title: 'Exec', agent: 'anbu', status: 'in_progress' }];

  const gemDir = todoSync.buildClientTodoDirective('gemini-cli', sampleTodos, sampleWalk);
  assert.equal(gemDir.client, 'gemini');
  assert.equal(gemDir.native_tool, todoSync.CLIENT_TODO_TOOLS.gemini.tool);

  assert.equal(todoSync.buildClientTodoDirective('claude-code', sampleTodos, sampleWalk).client, 'claudecode');
  assert.equal(todoSync.buildClientTodoDirective('oh-my-pi', sampleTodos, sampleWalk).client, 'omp');
  assert.equal(todoSync.buildClientTodoDirective('pi-dev', sampleTodos, sampleWalk).client, 'pi');
  assert.equal(todoSync.buildClientTodoDirective('pi.dev', sampleTodos, sampleWalk).client, 'pi');
  assert.equal(todoSync.buildClientTodoDirective('command-code', sampleTodos, sampleWalk).client, 'commandcode');

  const agyDir = todoSync.buildClientTodoDirective('antigravity-cli', sampleTodos, sampleWalk, { taskDir: '/tmp/agy-cli' });
  assert.equal(agyDir.client, 'antigravity');
  assert.equal(agyDir.native_tool, 'task_boundary');
  assert.equal(agyDir.artifact_file, 'task.md');
  assert.equal(agyDir.native_payload.cli_tool, 'update_steps');
  assert.ok(Array.isArray(agyDir.native_payload.update_steps_payload.steps));
  assert.ok(String(agyDir.native_payload.cli_fallback).includes('update_steps'));
});

test('Bug #13: remediateNode & executeNode clear stale failed Akatsuki gate cache so remediation re-scans cleanly', async () => {
  const wsDir = mkTmp('konoha-b13-ws-');
  const taskDir = mkTmp('konoha-b13-task-');
  fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'src', 'app.ts'), 'export function run() { try { return 1; } catch {} }\n', 'utf8');

  const reviewPath = path.join(taskDir, 'akatsuki_review.json');
  const failedReview = { gate_decision: 'failed', mode: 'blue', critical_count: 0, high_count: 1, findings: [{ id: 'SUPPRESSED_EMPTY_CATCH', severity: 'high' }] };
  fs.writeFileSync(reviewPath, JSON.stringify(failedReview), 'utf8');
  saveWorkflowStatus(taskDir, {
    task_id: 'b13_rem',
    project_path: wsDir,
    phase: 'review',
    selected_agent: 'anbu',
    slop_cycles: 0,
    remediation_reason: 'akatsuki_blue_mode_failed',
    akatsuki_review: failedReview,
    akatsuki_gate: { gate: 'akatsuki_security', mode: 'blue', decision: 'failed', passed: false },
    akatsuki_final_gate: { gate: 'akatsuki_security', mode: 'blue', decision: 'failed', passed: false },
    tasks: [{ id: 'task_1', agent: 'anbu', task: 'Fix hidden catch', status: 'completed' }]
  });

  const remRes = await remediateNode({ taskDir, threadId: 'b13-thread' });
  const remStatus = remRes.status as Record<string, any>;
  assert.equal(remStatus.akatsuki_review, undefined, 'remediateNode must clear stale failed akatsuki_review');
  assert.equal(remStatus.akatsuki_gate, undefined, 'remediateNode must clear stale failed akatsuki_gate');
  assert.equal(remStatus.akatsuki_final_gate, undefined, 'remediateNode must clear stale failed akatsuki_final_gate');
  assert.equal(fs.existsSync(reviewPath), false, 'remediateNode must remove stale failed akatsuki_review.json');

  // Fix workspace file, simulate remediation_1 completion, and verify executeNode re-scans and passes
  fs.writeFileSync(path.join(wsDir, 'src', 'app.ts'), 'export function run() { try { return 1; } catch (err) { throw err; } }\n', 'utf8');
  remStatus.tasks = remStatus.tasks.map((t: Record<string, any>) => ({ ...t, status: 'completed' }));
  // Re-inject a stale failed review like an in-flight checkpoint would, proving executeNode ALSO defensively invalidates on slop_cycles > 0
  remStatus.akatsuki_review = failedReview;
  remStatus.akatsuki_gate = { gate: 'akatsuki_security', mode: 'blue', decision: 'failed', passed: false };
  saveWorkflowStatus(taskDir, remStatus);

  const execRes = await executeNode({
    taskDir,
    projectPath: wsDir,
    prompt: 'Fix hidden catch in app.ts',
    skipAkatsukiBlueMode: false
  }) as Record<string, any>;
  const afterExec = execRes.status as Record<string, any>;
  assert.equal(afterExec.akatsuki_gate?.passed, true, 'executeNode must re-scan after remediation and pass on clean code');

  rmSyncWithRetry(wsDir, { recursive: true, force: true });
  rmSyncWithRetry(taskDir, { recursive: true, force: true });
});
