#!/usr/bin/env node
'use strict';

/**
 * End-to-end regression suite for `/konoha <prompt>` HITL Gate 1 and Gate 2
 * presentation across client harnesses (Antigravity, Claude Code, OMP, Cursor,
 * OpenCode) and guardrails against premature track skipping or auto-wiping.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry, tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const REPO = path.resolve(__dirname, '..');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-slash-hitl-home-'));
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-slash-hitl-ws-'));
const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-slash-hitl-db-'));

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
const setupConn = db.getConnection();
try {
  db.setupSchema(setupConn);
} finally {
  setupConn.close();
}
const sdlc = require(path.join(REPO, 'dist', 'src', 'workflow', 'kage-reviewer', 'sdlc_manager.js'));
const runtimeState = require(path.join(REPO, 'dist', 'src', 'mcp', 'runtime_state.js'));
const { KONOHA_COMMAND_BODY } = require(path.join(REPO, 'dist', 'src', 'client_commands.js'));
const routing = require(path.join(REPO, 'dist', 'src', 'mcp', 'workflow_sannin_routing.js'));
const gates = require(path.join(REPO, 'dist', 'src', 'mcp', 'workflow_gates.js'));
const hitlPicker = require(path.join(REPO, 'dist', 'src', 'mcp', 'hitl_picker.js'));
const server = require(path.join(REPO, 'dist', 'src', 'file_tools_mcp.js'));

let rpcId = 1;
async function callTool(name, args) {
  const res = await server.handleToolCall(rpcId++, {
    name,
    arguments: JSON.stringify(args)
  });
  return JSON.parse(res.result.content[0].text);
}

async function runTests() {
  try {
    // Slash command and hook templates preserve `/konoha` and instruct Gate 1/2 STOP + picker rules.
    assert.ok(KONOHA_COMMAND_BODY.includes('"/konoha $ARGUMENTS"'), 'KONOHA_COMMAND_BODY must preserve /konoha prefix');
    assert.ok(KONOHA_COMMAND_BODY.includes('awaiting_human'), 'KONOHA_COMMAND_BODY must pause on awaiting_human');
    assert.ok(KONOHA_COMMAND_BODY.includes('picker.tool') && KONOHA_COMMAND_BODY.includes('choice'), 'KONOHA_COMMAND_BODY must instruct picker rendering and sannin verdict submission');

    const reminderSrc = fs.readFileSync(path.join(REPO, 'packages', 'domain', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.ts'), 'utf8');
    assert.ok(reminderSrc.includes('awaiting_human') && reminderSrc.includes('picker'), 'workflow_reminder must reinforce HITL picker stopping');
    const promptHookSrc = fs.readFileSync(path.join(REPO, 'src', 'prompt_hook.ts'), 'utf8');
    assert.ok(promptHookSrc.includes('awaiting_human'), 'SELF_NUDGE in prompt_hook must reinforce HITL picker stopping');

    // Explicit `/konoha` and `@konoha` force `full_sdlc` even on short/fix/search prompts,
    //    while `/sannin` without `/konoha` keeps existing fast_track heuristics.
    for (const p of ['/konoha fix typo', '/konoha check logs', '/konoha: explain auth', '@konoha hello']) {
      const parsed = routing.parseKonohaCommandInvocation(p);
      assert.strictEqual(parsed.invocationMode, 'konoha_orchestrator', `${p} must use konoha_orchestrator`);
      assert.strictEqual(parsed.explicitSlash, true, `${p} must set explicitSlash: true`);
      assert.strictEqual(routing.classifyExecutionTrack(p), 'full_sdlc', `${p} must enter full_sdlc`);
    }
    assert.strictEqual(routing.classifyExecutionTrack('/sannin triage the issue'), 'fast_track');
    assert.strictEqual(routing.classifyExecutionTrack('/anbu fix typo'), 'fast_track');

    // Stale prior KONOHA_TASK_ID marked completed without gate2_verdict must NOT skip Gate 2,
    //    and `'unattributed'` in runtimeState must NOT downgrade Antigravity's native ask_question picker.
    const oldTaskId = 'task_stale_previous';
    sdlc.createTask({ id: oldTaskId, description: 'prior task', status: 'completed', project_path: workspace });
    process.env.KONOHA_TASK_ID = oldTaskId;
    process.env.ACTIVE_CLIENT = 'antigravity';
    process.env.KONOHA_CLIENT = 'antigravity';
    runtimeState.setActiveClient('unattributed');

    // Turn 1: Short `/konoha fix greet edge case` MUST reach Gate 1 (`awaiting_human`) with `ask_question` picker.
    const t1 = await callTool('sannin', {
      prompt: '/konoha fix greet edge case',
      project_path: workspace,
      session_id: 'sess-agy-1'
    });
    assert.strictEqual(t1.status, 'awaiting_human', `Expected Gate 1 awaiting_human, got ${JSON.stringify(t1)}`);
    assert.strictEqual(t1.hitlPending, true);
    assert.strictEqual(t1.hitl_gate, 'Gate 1 (Plan Approval)');
    assert.strictEqual(t1.client, 'antigravity');
    assert.ok(t1.picker && t1.picker.transport === 'native_tool' && t1.picker.tool === 'ask_question', 'Antigravity Gate 1 must bind native ask_question picker');
    const taskDir = t1.task_dir;

    // Re-calling sannin with the original prompt (omitting `choice`) MUST re-present Gate 1, never reject or wipe it.
    const t1Stale = await callTool('sannin', {
      prompt: '/konoha fix greet edge case',
      task_dir: taskDir,
      project_path: workspace,
      session_id: 'sess-agy-1'
    });
    assert.strictEqual(t1Stale.status, 'awaiting_human', 'Stale prompt without choice must re-present Gate 1');
    assert.strictEqual(t1Stale.hitl_gate, 'Gate 1 (Plan Approval)');

    // Seed a >32KB (>8192 tokens) plan and verify Gate 1 still returns awaiting_human instead of paused_budget_exceeded.
    const statusBeforeLarge = JSON.parse(fs.readFileSync(path.join(taskDir, 'status.json'), 'utf8'));
    statusBeforeLarge.plan = '# Large Plan\n' + '- [anbu]: Implement step details\n'.repeat(1200);
    fs.writeFileSync(path.join(taskDir, 'status.json'), JSON.stringify(statusBeforeLarge, null, 2));
    const t1Large = await callTool('sannin', {
      task_dir: taskDir,
      project_path: workspace,
      session_id: 'sess-agy-1'
    });
    assert.strictEqual(t1Large.status, 'awaiting_human', 'Large Gate 1 plan (>8192 tok) must remain awaiting_human, not paused_budget_exceeded');

    // Approve Gate 1 explicitly.
    const t2 = await callTool('sannin', {
      task_dir: taskDir,
      choice: '1. Compact and approve',
      project_path: workspace,
      session_id: 'sess-agy-1'
    });
    assert.strictEqual(t2.status, 'spawn_pending', `Expected spawn_pending after Gate 1 approval, got ${JSON.stringify(t2)}`);
    assert.ok(Array.isArray(t2.spawn_pending) && t2.spawn_pending.length > 0);

    // Mid-flight resume with a rephrased prompt must preserve plan_approved, tasks, and gate1_verdict in DB.
    await callTool('sannin', {
      prompt: 'continue implementing greet fix',
      task_dir: taskDir,
      project_path: workspace,
      session_id: 'sess-agy-1'
    });
    const midFlightStatus = JSON.parse(fs.readFileSync(path.join(taskDir, 'status.json'), 'utf8'));
    assert.strictEqual(midFlightStatus.plan_approved, true, 'Mid-flight prompt resume must never reset plan_approved');
    assert.ok(Array.isArray(midFlightStatus.tasks) && midFlightStatus.tasks.length > 0, 'Mid-flight prompt resume must preserve tasks');
    const midFlightDb = sdlc.getTask(t1.task_id);
    assert.strictEqual(midFlightDb && midFlightDb.evidence && midFlightDb.evidence.gate1_verdict, 'approved', 'Mid-flight resume must preserve gate1_verdict in DB');

    // Add a gitignored untracked .env to verify Akatsuki secret audit does not block Gate 2 on local gitignored .env files.
    fs.writeFileSync(path.join(workspace, '.gitignore'), '.env\n', 'utf8');
    fs.writeFileSync(path.join(workspace, '.env'), 'LOCAL_DEV_KEY=ignore_me\n', 'utf8');

    // Report all pending slices as completed with a modified file and passing validation.
    for (const slice of t2.spawn_pending) {
      const repRes = await callTool('report_from_agent', {
        agent: slice.agent || 'anbu',
        task_id: slice.task_id,
        task_dir: taskDir,
        project_path: workspace,
        status: 'completed',
        summary: 'Implemented greet fix with unit verification.',
        files_modified: ['app.js'],
        validation: ['node tests/greet.test.js exited 0']
      });
      assert.strictEqual(repRes.task_status, 'completed', `report_from_agent must succeed even with agent alias: ${JSON.stringify(repRes)}`);
      assert.strictEqual(repRes.verified, true);
    }

    const afterReportStatus = JSON.parse(fs.readFileSync(path.join(taskDir, 'status.json'), 'utf8'));
    assert.ok(Array.isArray(afterReportStatus.changed_files) && afterReportStatus.changed_files.includes('app.js'), 'report_from_agent must accumulate changed_files on status.json');

    // Resume workflow: MUST raise Gate 2 despite stale env.KONOHA_TASK_ID!
    const t3 = await callTool('sannin', {
      task_dir: taskDir,
      project_path: workspace,
      session_id: 'sess-agy-1'
    });
    assert.strictEqual(t3.status, 'awaiting_human', `Expected Gate 2 awaiting_human, got ${JSON.stringify(t3)}`);
    assert.strictEqual(t3.hitlPending, true);
    assert.strictEqual(t3.hitl_gate, 'Gate 2 (Delivery Sign-Off)');
    assert.ok(t3.picker && t3.picker.transport === 'native_tool' && t3.picker.tool === 'ask_question', 'Antigravity Gate 2 must bind native ask_question picker');

    // Re-calling sannin with a non-choice prompt while Gate 2 is pending MUST keep Gate 2 paused!
    const t3Stale = await callTool('sannin', {
      prompt: '/konoha fix greet edge case',
      task_dir: taskDir,
      project_path: workspace,
      session_id: 'sess-agy-1'
    });
    assert.strictEqual(t3Stale.status, 'awaiting_human', 'Stale prompt without choice must re-present Gate 2');
    assert.strictEqual(t3Stale.hitl_gate, 'Gate 2 (Delivery Sign-Off)');

    // Verify picker bindings for all 8 supported clients on pending Gate 2.
    for (const [clientName, expectedTransport, expectedTool] of [
      ['antigravity', 'native_tool', 'ask_question'],
      ['claudecode', 'native_tool', 'AskUserQuestion'],
      ['omp', 'native_tool', 'ask'],
      ['cursor', 'chat_choice', undefined],
      ['opencode', 'chat_choice', undefined],
      ['commandcode', 'chat_choice', undefined],
      ['codex', 'chat_choice', undefined],
      ['pi', 'chat_choice', undefined]
    ]) {
      const payload = JSON.parse(gates.buildGate2Prompt(afterReportStatus, taskDir, path.basename(taskDir), {
        confidence: 100,
        client: clientName
      }));
      assert.strictEqual(payload.picker.transport, expectedTransport, `${clientName} picker transport mismatch`);
      assert.strictEqual(payload.picker.tool, expectedTool, `${clientName} picker tool mismatch`);
    }

    // Web Picker payload builder must accept both legacy `delivery_signoff` and `pending_human_signoff` while preserving client.
    const legacyPendingPayload = gates.buildPendingGatePayload({
      status: { ...afterReportStatus, hitl_gate: 'delivery_signoff', phase: 'synthesize', human_signed_off: false, client: 'antigravity', confidence: 100 },
      resolvedTaskDir: taskDir,
      taskId: t1.task_id
    });
    assert.ok(legacyPendingPayload && legacyPendingPayload.picker && legacyPendingPayload.picker.tool === 'ask_question', 'buildPendingGatePayload must support delivery_signoff with preserved client');

    // Sign off Gate 2 -> completes task and persists gate2_verdict = signed_off on the task's own DB record.
    const t4 = await callTool('sannin', {
      task_dir: taskDir,
      choice: '1. Compact and approve',
      project_path: workspace,
      session_id: 'sess-agy-1'
    });
    assert.strictEqual(t4.status, 'completed', `Expected completed after Gate 2 sign-off, got ${JSON.stringify(t4)}`);
    assert.strictEqual(t4.phase, 'done');

    const ownTaskId = t1.task_id;
    const ownDbRecord = sdlc.getTask(ownTaskId);
    assert.strictEqual(ownDbRecord && ownDbRecord.evidence && ownDbRecord.evidence.gate2_verdict, 'signed_off', 'Gate 2 sign-off must update the current task record, not stale KONOHA_TASK_ID');

    // Branch B `/konoha build landing page` must also enforce Gate 1 (`awaiting_human`).
    const tBranchB = await callTool('sannin', {
      prompt: '/konoha build landing page',
      project_path: workspace,
      session_id: 'sess-agy-branchb'
    });
    assert.strictEqual(tBranchB.status, 'awaiting_human', `Branch B /konoha must trigger Gate 1, got ${JSON.stringify(tBranchB)}`);
    assert.strictEqual(tBranchB.hitl_gate, 'Gate 1 (Plan Approval)');
    assert.ok(tBranchB.picker && tBranchB.picker.tool === 'ask_question');

    // Legacy workflow_runner fallback: initial `in_progress` + `full_sdlc` must still enforce Gate 1,
    // and completed DB status without gate2_verdict must still enforce Gate 2.
    const { runMcpWorkflow } = require(path.join(REPO, 'dist', 'src', 'mcp', 'workflow_runner.js'));
    const fallbackDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-runner-fallback-'));
    try {
      const fbId = 'task_runner_fb_1';
      sdlc.createTask({
        id: fbId,
        description: 'Fallback runner check',
        status: 'in_progress',
        evidence: { execution_track: 'full_sdlc' },
        project_path: workspace
      });
      fs.writeFileSync(path.join(fallbackDir, 'status.json'), JSON.stringify({
        task_id: fbId,
        phase: 'plan',
        hitl_gate: 'plan_approval',
        plan_approved: false,
        client: 'antigravity',
        plan: '- [anbu]: Implement check',
        tasks: [{ id: 't-1', agent: 'anbu', task: 'Implement check', status: 'pending' }]
      }, null, 2));
      const fbG1 = JSON.parse(runMcpWorkflow(fallbackDir));
      assert.strictEqual(fbG1.status, 'pending_plan_approval', 'workflow_runner must not treat initial Sannin in_progress as Gate 1 approved');

      sdlc.updateTask(fbId, { status: 'completed', evidence: { gate1_verdict: 'approved' } });
      fs.writeFileSync(path.join(fallbackDir, 'status.json'), JSON.stringify({
        task_id: fbId,
        phase: 'synthesize',
        hitl_gate: 'pending_human_signoff',
        plan_approved: true,
        human_signed_off: false,
        client: 'antigravity',
        confidence: 100,
        tasks: [{ id: 't-1', agent: 'anbu', task: 'Implement check', status: 'completed', result: 'ok', validation: ['pass'] }]
      }, null, 2));
      const fbG2 = JSON.parse(runMcpWorkflow(fallbackDir));
      assert.strictEqual(fbG2.status, 'pending_human_signoff', 'workflow_runner must require gate2_verdict=signed_off');

      fs.writeFileSync(path.join(fallbackDir, 'status.json'), JSON.stringify({
        task_id: fbId,
        phase: 'done',
        plan_approved: true,
        human_signed_off: false,
        client: 'antigravity',
        confidence: 100,
        tasks: [{ id: 't-1', agent: 'anbu', task: 'Implement check', status: 'completed', result: 'ok', validation: ['pass'] }]
      }, null, 2));
      const fbDoneUnsigned = JSON.parse(runMcpWorkflow(fallbackDir));
      assert.strictEqual(fbDoneUnsigned.status, 'pending_human_signoff', 'phase=done without human_signed_off must not bypass Gate 2');
    } finally {
      rmSyncWithRetry(fallbackDir, { maxRetries: 60, retryDelayMs: 500 });
    }

    // Client detection must recognize ANTIGRAVITY_* IDE env vars.
    const clientDetection = require(path.join(REPO, 'dist', 'src', 'client_detection.js'));
    const prevAct = process.env.ACTIVE_CLIENT;
    const prevKc = process.env.KONOHA_CLIENT;
    const prevConv = process.env.ANTIGRAVITY_CONVERSATION_ID;
    const prevAgyExe = process.env.ANTIGRAVITY_AGENTAPI_EXE;
    delete process.env.ACTIVE_CLIENT;
    delete process.env.KONOHA_CLIENT;
    delete process.env.ANTIGRAVITY_CONVERSATION_ID;
    process.env.ANTIGRAVITY_AGENTAPI_EXE = '/usr/local/bin/agy';
    assert.strictEqual(clientDetection.detectActiveClient(), 'antigravity', 'detectActiveClient must recognize ANTIGRAVITY_* env vars');
    if (prevAct !== undefined) process.env.ACTIVE_CLIENT = prevAct;
    if (prevKc !== undefined) process.env.KONOHA_CLIENT = prevKc;
    if (prevConv !== undefined) process.env.ANTIGRAVITY_CONVERSATION_ID = prevConv;
    if (prevAgyExe === undefined) delete process.env.ANTIGRAVITY_AGENTAPI_EXE;
    else process.env.ANTIGRAVITY_AGENTAPI_EXE = prevAgyExe;

    // Direct hitl_picker._normalizePickerClient unit checks: gemini/gemini-cli/gemini-* stay distinct from Antigravity while mapClientName aliases map cleanly.
    assert.strictEqual(hitlPicker._normalizePickerClient('gemini'), 'gemini');
    assert.strictEqual(hitlPicker._normalizePickerClient('gemini-cli'), 'gemini');
    assert.strictEqual(hitlPicker._normalizePickerClient('GEMINI-2.5-PRO'), 'gemini');
    assert.strictEqual(hitlPicker._normalizePickerClient('gemini-flash'), 'gemini');
    assert.strictEqual(hitlPicker.resolvePickerBinding('gemini-cli').transport, 'chat_choice');
    assert.strictEqual(hitlPicker.resolvePickerBinding('gemini-2.5-pro').transport, 'chat_choice');
    assert.strictEqual(hitlPicker._normalizePickerClient('claude-code'), 'claudecode');
    assert.strictEqual(hitlPicker._normalizePickerClient('agy'), 'antigravity');
    assert.strictEqual(hitlPicker._normalizePickerClient('oh-my-pi'), 'omp');
    assert.strictEqual(hitlPicker._normalizePickerClient('command-code'), 'commandcode');
    assert.strictEqual(hitlPicker._normalizePickerClient('open-code'), 'opencode');
    assert.strictEqual(hitlPicker._normalizePickerClient('pi-dev'), 'pi');
    assert.strictEqual(hitlPicker._normalizePickerClient('openai-codex'), 'codex');
    assert.strictEqual(hitlPicker._normalizePickerClient(''), '');
    assert.strictEqual(hitlPicker._normalizePickerClient(null), '');
    assert.strictEqual(hitlPicker._normalizePickerClient('custom-ide'), 'custom-ide');
    assert.strictEqual(hitlPicker.resolvePickerBinding('custom-ide').transport, 'chat_choice');

    // Terminal completeNode must never return paused_budget_exceeded even when finalOutput pushes turnTokensUsed past tokenBudget,
    // while mid-flight budget pauses before node_complete (even with phase === 'done') must stay paused_budget_exceeded.
    const { completeNode } = require(path.join(REPO, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'complete.js'));
    const { formatGraphOutput } = require(path.join(REPO, 'dist', 'src', 'mcp', 'langgraph', 'index.js'));
    const completeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-slash-complete-'));
    try {
      const doneRes = await completeNode({
        taskDir: completeDir,
        threadId: 'thread-terminal-budget',
        turnTokensUsed: 8150,
        tokenBudget: 8192,
        status: { task_id: 'task_terminal_budget', phase: 'done', confidence: 100, tasks: [] }
      });
      assert.strictEqual(doneRes.budgetExceeded, false, 'completeNode must never trip budgetExceeded at __end__');
      const formattedDone = formatGraphOutput(doneRes);
      assert.strictEqual(formattedDone.status, 'completed');
      assert.strictEqual(formattedDone.workflow_complete, true);
      assert.strictEqual(formattedDone.next_action, 'Workflow complete.');
    } finally {
      tryRmSyncWithRetry(completeDir, { label: 'completeDir', maxRetries: 20, retryDelayMs: 100, ignoreRetryablePlatforms: ['win32'] });
    }
    const pausedPreComplete = formatGraphOutput({
      phase: 'done',
      budgetExceeded: true,
      resumeNode: 'node_complete',
      result: { status: 'paused_budget_exceeded', resume_node: 'node_complete', workflow_complete: false }
    });
    assert.strictEqual(pausedPreComplete.status, 'paused_budget_exceeded');
    assert.strictEqual(pausedPreComplete.workflow_complete, false);

    console.log('test_konoha_slash_hitl_gates: PASS');
  } finally {
    process.env = savedEnv;
    // Windows can hold the SQLite handle past process exit; a leftover temp dir
    // is not a test failure, an assertion is.
    for (const dir of [home, workspace, dbDir]) {
      tryRmSyncWithRetry(dir, {
        label: path.basename(dir),
        maxRetries: 120,
        retryDelayMs: 500,
        ignoreRetryablePlatforms: ['win32']
      });
    }
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
