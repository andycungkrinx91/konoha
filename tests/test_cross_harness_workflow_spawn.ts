const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { isKonohaInvocationPrompt } = require('../dist/src/hook-base');
const { buildClaudeCodeNativeBlockerSource, buildClaudeCodeStopGateSource } = require('../dist/src/mcp_clients/claude_code_hooks');
const { buildCursorEnforcementHookSource } = require('../dist/src/cursor_hooks');
const { buildOpenCodePluginSource } = require('../dist/src/opencode_plugin_template');
const { buildPiBlockerExtensionSource } = require('../dist/src/pi_blocker_template');
const { buildOmpBlockerExtensionSource } = require('../dist/src/omp_blocker_template');
const { saveWorkflowStatus, loadWorkflowStatus } = require('../dist/src/mcp/workflow_common');
const { applyAgentReportToTodos, resolveInferredReportTaskDir } = require('../dist/src/mcp/todo_walkthrough_sync');
const { resolveActiveSessionsPath, upsertActiveWorkflowSession } = require('@konoha/domain');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

function runCrossHarnessTests(): void {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-cross-harness-'));
  const prevKonohaHome = process.env.KONOHA_HOME;
  try {
    const fakeKonohaHome = path.join(tmpBase, 'konoha_home');
    fs.mkdirSync(fakeKonohaHome, { recursive: true });
    process.env.KONOHA_HOME = fakeKonohaHome;

    const cleanEnv: NodeJS.ProcessEnv = { ...process.env, KONOHA_HOME: fakeKonohaHome };
    delete cleanEnv.KONOHA_MANAGED_CONTEXT;
    delete cleanEnv.KONOHA_TASK_ID;
    delete cleanEnv.KONOHA_ACTIVE_SESSION;

    const hookBin = path.join(tmpBase, 'hooks');
    fs.mkdirSync(hookBin, { recursive: true });
    const claudeNative = path.join(hookBin, 'claude_native.js');
    const claudeStop = path.join(hookBin, 'claude_stop.js');
    const cursorHook = path.join(hookBin, 'cursor_hook.js');
    fs.writeFileSync(claudeNative, buildClaudeCodeNativeBlockerSource(), 'utf8');
    fs.writeFileSync(claudeStop, buildClaudeCodeStopGateSource(), 'utf8');
    fs.writeFileSync(cursorHook, buildCursorEnforcementHookSource(), 'utf8');

    const runHook = (script: string, payload: Record<string, unknown>) =>
      spawnSync(process.execPath, [script], { input: JSON.stringify(payload), encoding: 'utf8', env: cleanEnv });

    const sessionsFile = resolveActiveSessionsPath();
    const normTaskKey = (d: string) => `task:${(process.platform === 'win32' ? path.resolve(d).toLowerCase() : path.resolve(d)).replace(/\\/g, '/')}`;
    const readSessions = () => (fs.existsSync(sessionsFile) ? JSON.parse(fs.readFileSync(sessionsFile, 'utf8')).sessions || {} : {});

    // Claude Code XML slash-command & expanded skill banner recognition
    assert.strictEqual(
      isKonohaInvocationPrompt('<command-message>konoha</command-message> <command-name>/konoha</command-name> <command-args>review</command-args>'),
      true,
      'Claude XML <command-name>/konoha</command-name> must activate Konoha session enforcement'
    );
    assert.strictEqual(
      isKonohaInvocationPrompt('Base directory for this skill: /home/user/.claude/skills/konoha\n# Konoha'),
      true,
      'Expanded konoha skill banner must activate Konoha session enforcement'
    );

    // Canonical SKILL.md must carry the mandatory /konoha execution workflow for skill-over-command clients
    const skillMd = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'templates', 'skills', 'konoha', 'SKILL.md'), 'utf8');
    assert.ok(skillMd.includes('konoha.sannin({ prompt: "/konoha'), 'Canonical SKILL.md must instruct immediate konoha.sannin invocation');
    assert.ok(skillMd.includes('spawn_pending'), 'Canonical SKILL.md must enforce mandatory lazy spawning on spawn_pending');
    assert.ok(skillMd.includes('konoha.report_from_agent'), 'Canonical SKILL.md must require report_from_agent before Gate 2');

    // OpenCode, Pi, and OMP TS templates must type checkCommandGuardrails with optional 2nd param & never reset retry counters in before_agent_start
    for (const [name, src] of [
      ['OpenCode', buildOpenCodePluginSource()],
      ['Pi', buildPiBlockerExtensionSource()],
      ['OMP', buildOmpBlockerExtensionSource()]
    ] as const) {
      assert.ok(src.includes('options?: { requireRtk?: boolean }'), `${name} template must declare optional 2nd options param on checkCommandGuardrails`);
    }

    // Cross-client isolation: Antigravity spawn_pending must not trap Claude/Cursor Stop hooks on the same workspace
    const crossProj = path.join(tmpBase, 'proj_cross_client');
    const agyTask = path.join(tmpBase, 'task_agy_cross');
    fs.mkdirSync(crossProj, { recursive: true });
    fs.mkdirSync(agyTask, { recursive: true });
    saveWorkflowStatus(agyTask, {
      client: 'antigravity',
      project_path: crossProj,
      session_id: 'agy-s1',
      phase: 'execute',
      status: 'spawn_pending',
      tasks: [{ id: 't1', agent: 'genin', status: 'spawn_pending' }],
      spawn_pending: [{ task_id: 't1', agent: 'genin' }]
    });
    assert.strictEqual(runHook(claudeStop, { cwd: crossProj, session_id: 'claude-other' }).stdout.trim(), '', 'Antigravity task must not block Claude Stop hook');
    assert.strictEqual(runHook(cursorHook, { hook_event_name: 'stop', cwd: crossProj, conversation_id: 'cur-other' }).stdout.trim(), '', 'Antigravity task must not block Cursor Stop hook');

    // Zombie deleted task_dir/status.json records must be ignored by hooks
    const zombieProj = path.join(tmpBase, 'proj_zombie');
    const zombieTask = path.join(tmpBase, 'task_zombie');
    fs.mkdirSync(zombieProj, { recursive: true });
    fs.mkdirSync(zombieTask, { recursive: true });
    saveWorkflowStatus(zombieTask, {
      client: 'claudecode',
      project_path: zombieProj,
      session_id: 'z-1',
      phase: 'execute',
      status: 'spawn_pending',
      tasks: [{ id: 't1', agent: 'genin', status: 'spawn_pending' }],
      spawn_pending: [{ task_id: 't1', agent: 'genin' }]
    });
    rmSyncWithRetry(zombieTask, { recursive: true, force: true });
    assert.strictEqual(runHook(claudeStop, { cwd: zombieProj, session_id: 'z-1' }).stdout.trim(), '', 'Deleted task_dir with missing status.json must not block Stop hook');

    // Terminal phase='error' / status='failed' must not trap Stop hook
    const errProj = path.join(tmpBase, 'proj_err_term');
    const errTask = path.join(tmpBase, 'task_err_term');
    fs.mkdirSync(errProj, { recursive: true });
    fs.mkdirSync(errTask, { recursive: true });
    saveWorkflowStatus(errTask, {
      client: 'claudecode',
      project_path: errProj,
      session_id: 'err-1',
      phase: 'error',
      status: 'failed',
      tasks: [{ id: 't1', agent: 'genin', status: 'spawn_pending' }],
      spawn_pending: [{ task_id: 't1', agent: 'genin' }]
    });
    assert.strictEqual(runHook(claudeStop, { cwd: errProj, session_id: 'err-1' }).stdout.trim(), '', 'Terminal phase=error workflow must not trap Stop hook');

    // Explicit /konoha without sannin (phase='active', task_dir='') blocks inline Edit & premature Stop
    const skipSanninProj = path.join(tmpBase, 'proj_skip_sannin');
    fs.mkdirSync(skipSanninProj, { recursive: true });
    upsertActiveWorkflowSession({
      client: 'claudecode',
      projectPath: skipSanninProj,
      sessionId: 'skip-sannin-1',
      phase: 'active',
      status: 'active',
      explicitKonoha: true
    });
    const skipWriteDeny = JSON.parse(
      runHook(claudeNative, {
        hook_event_name: 'PreToolUse',
        tool_name: 'Edit',
        tool_input: { file_path: path.join(skipSanninProj, 'app.ts') },
        cwd: skipSanninProj,
        session_id: 'skip-sannin-1'
      }).stdout.trim()
    );
    assert.strictEqual(skipWriteDeny.hookSpecificOutput.permissionDecision, 'deny', 'Explicit /konoha before sannin must block inline Edit');
    assert.match(skipWriteDeny.reason, /konoha\.sannin/i);
    const skipStopDeny = JSON.parse(
      runHook(claudeStop, { cwd: skipSanninProj, session_id: 'skip-sannin-1' }).stdout.trim()
    );
    assert.strictEqual(skipStopDeny.decision, 'block', 'Explicit /konoha that never called sannin must block Stop');
    assert.match(skipStopDeny.reason, /konoha\.sannin/i);

    // applyAgentReportToTodos removes completed tasks from spawn_pending & resolveInferredReportTaskDir finds active task when task_dir is omitted
    const clearSpawnTask = path.join(tmpBase, 'task_clear_spawn');
    const clearSpawnProj = path.join(tmpBase, 'proj_clear_spawn');
    fs.mkdirSync(clearSpawnTask, { recursive: true });
    fs.mkdirSync(clearSpawnProj, { recursive: true });
    const spawnWfStatus = {
      client: 'claudecode',
      project_path: clearSpawnProj,
      session_id: 'clear-sp-1',
      phase: 'execute',
      status: 'spawn_pending',
      tasks: [{ id: 'task_1', agent: 'genin', status: 'spawn_pending' }],
      spawn_pending: [{ task_id: 'task_1', agent: 'genin', spawn_directive: 'Agent(...)' }]
    };
    saveWorkflowStatus(clearSpawnTask, spawnWfStatus);
    const inferredDir = resolveInferredReportTaskDir({
      projectPath: clearSpawnProj,
      sessionId: 'clear-sp-1',
      client: 'claudecode',
      cleanAgent: 'genin',
      loadStatusFn: (d: string) => loadWorkflowStatus(d),
      validateDispatchFn: () => true
    });
    assert.strictEqual(path.resolve(inferredDir), path.resolve(clearSpawnTask), 'resolveInferredReportTaskDir must locate active spawn_pending task when task_dir is omitted');

    applyAgentReportToTodos(spawnWfStatus, 'genin', null, 'completed', { summary: 'Reviewed codebase', verified: true });
    assert.strictEqual(spawnWfStatus.spawn_pending.length, 0, 'Completed agent report must remove finished task from workflowStatus.spawn_pending');
    spawnWfStatus.status = 'in_progress';
    saveWorkflowStatus(clearSpawnTask, spawnWfStatus);
    assert.strictEqual(readSessions()[normTaskKey(clearSpawnTask)].spawn_pending, false, 'active_sessions must clear spawn_pending once task_1 is reported complete');

    console.log('PASS: test_cross_harness_workflow_spawn.ts');
  } finally {
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevKonohaHome;
    rmSyncWithRetry(tmpBase, { recursive: true, force: true });
  }
}

runCrossHarnessTests();
