// DB isolation: keep test writes out of the production ~/.konoha/konoha.db
require('./helpers/isolate_db.ts');

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const REPO = path.resolve(__dirname, '..');
const { REMINDER } = require(path.join(REPO, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js'));
const { KONOHA_COMMAND_BODY } = require(path.join(REPO, 'dist', 'src', 'client_commands.js'));
const { buildWorkflowHookHelperSource } = require('@konoha/primitives');
const { buildCursorEnforcementHookSource } = require(path.join(REPO, 'dist', 'src', 'cursor_hooks.js'));
const { buildOpenCodePluginSource } = require(path.join(REPO, 'dist', 'src', 'opencode_plugin_template.js'));
const { buildOmpBlockerExtensionSource } = require(path.join(REPO, 'dist', 'src', 'omp_blocker_template.js'));
const { buildPiBlockerExtensionSource } = require(path.join(REPO, 'dist', 'src', 'pi_blocker_template.js'));

function loadTsModule(tsCode: string, tmpDir: string, fileName: string): { default: (api: unknown) => void } {
  const runnable = tsCode
    .replace(/^import type .*$/gm, '')
    .replace(/^import \{ DefaultResourceLoader \} from .*$/gm, 'const DefaultResourceLoader: any = undefined;');
  const tsPath = path.join(tmpDir, fileName);
  fs.writeFileSync(tsPath, runnable, 'utf8');
  delete require.cache[require.resolve(tsPath)];
  const mod = require(tsPath) as { default?: (api: unknown) => void };
  return { default: mod.default || (mod as unknown as (api: unknown) => void) };
}

function runTests(): void {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-hook-budget-'));
  const projDir = path.join(tmpHome, 'proj');
  const binDir = path.join(tmpHome, 'bin');
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  const prevKonohaHome = process.env.KONOHA_HOME;
  const konohaHome = path.join(tmpHome, '.konoha');
  process.env.KONOHA_HOME = konohaHome;

  try {
    // Static reminder byte budgets
    const remBytes = Buffer.byteLength(REMINDER, 'utf8');
    assert.ok(remBytes <= 450, `REMINDER (${remBytes} B) must stay <= 450 B`);
    const cmdBytes = Buffer.byteLength(KONOHA_COMMAND_BODY, 'utf8');
    assert.ok(cmdBytes <= 650, `KONOHA_COMMAND_BODY (${cmdBytes} B) must stay <= 650 B`);

    const helperSrc = buildWorkflowHookHelperSource();
    const liveMatch = helperSrc.match(/const KONOHA_LIVE_WORKFLOW_REMINDER = (\[[\s\S]*?\]\.join\(' '\));/);
    assert.ok(liveMatch, 'KONOHA_LIVE_WORKFLOW_REMINDER must be defined in helper source');
    const liveReminder = (new Function(`return ${liveMatch![1]};`))() as string;
    const liveBytes = Buffer.byteLength(liveReminder, 'utf8');
    assert.ok(liveBytes <= 450, `KONOHA_LIVE_WORKFLOW_REMINDER (${liveBytes} B) must stay <= 450 B`);

    const promptHookSrc = fs.readFileSync(path.join(REPO, 'src', 'prompt_hook.ts'), 'utf8');
    const selfMatch = promptHookSrc.match(/ephemeralMessage:\s*\n\s*('[^']+')/);
    assert.ok(selfMatch, 'SELF_NUDGE ephemeralMessage must exist in prompt_hook.ts');
    const selfBytes = Buffer.byteLength(selfMatch![1].slice(1, -1), 'utf8');
    assert.ok(selfBytes <= 450, `SELF_NUDGE (${selfBytes} B) must stay <= 450 B`);
    console.log(`✓ Static templates bounded: REMINDER=${remBytes}B, CMD=${cmdBytes}B, LIVE=${liveBytes}B, SELF=${selfBytes}B`);

    // Cursor beforeSubmitPrompt one-shot reminder -> 0 B on Turn 2+ steady state -> phase delta on change
    const cursorScript = path.join(binDir, 'cursor_hook.js');
    fs.writeFileSync(cursorScript, buildCursorEnforcementHookSource(), 'utf8');
    const hookEnv = { ...process.env, KONOHA_HOME: konohaHome };

    const curT1 = JSON.parse(spawnSync(process.execPath, [cursorScript], {
      input: JSON.stringify({ hook_event_name: 'beforeSubmitPrompt', prompt: '/konoha fix bug', cwd: projDir, conversation_id: 'cur-b1' }),
      encoding: 'utf8',
      env: hookEnv
    }).stdout.trim()) as { continue: boolean; additional_context?: string };
    assert.strictEqual(curT1.continue, true);
    assert.ok(curT1.additional_context && curT1.additional_context.includes('[konoha]'), 'Turn 1 must emit full live reminder');

    const curT2 = JSON.parse(spawnSync(process.execPath, [cursorScript], {
      input: JSON.stringify({ hook_event_name: 'beforeSubmitPrompt', prompt: 'continue fixing bug', cwd: projDir, conversation_id: 'cur-b1' }),
      encoding: 'utf8',
      env: hookEnv
    }).stdout.trim()) as { continue: boolean; additional_context?: string };
    assert.strictEqual(curT2.continue, true);
    assert.strictEqual(curT2.additional_context, undefined, 'Steady-state Turn 2+ must emit 0 B additional_context');

    // Simulate phase transition -> concise <= 120 B delta
    const { upsertActiveWorkflowSession } = require(path.join(REPO, 'packages', 'domain', 'dist', 'workflow', 'sannin-orchestrator', 'active_sessions.js'));
    const phaseTaskDir = path.join(konohaHome, 'tmp', 'cursor', 'p1', 'cur-b1', 'scratch', 'tasks', 't_phase');
    fs.mkdirSync(phaseTaskDir, { recursive: true });
    fs.writeFileSync(path.join(phaseTaskDir, 'status.json'), JSON.stringify({ task_id: 't_phase', phase: 'execute', status: 'spawn_pending' }), 'utf8');
    upsertActiveWorkflowSession({
      taskDir: phaseTaskDir,
      client: 'cursor', projectPath: projDir, sessionId: 'cur-b1', phase: 'execute', status: 'spawn_pending', spawnPending: true
    });
    const curT3 = JSON.parse(spawnSync(process.execPath, [cursorScript], {
      input: JSON.stringify({ hook_event_name: 'beforeSubmitPrompt', prompt: 'status update', cwd: projDir, conversation_id: 'cur-b1' }),
      encoding: 'utf8',
      env: hookEnv
    }).stdout.trim()) as { continue: boolean; additional_context?: string };
    assert.ok(curT3.additional_context && curT3.additional_context.length > 0 && curT3.additional_context.length <= 120, 'Phase transition must emit concise <=120 B delta');
    console.log('✓ Cursor beforeSubmitPrompt: Turn 1 full -> Turn 2 0 B -> Phase transition delta verified');

    // workflow_reminder.js one-shot on Command Code / Claude Code
    const wfRemPath = path.join(REPO, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js');
    const cc1 = spawnSync(process.execPath, [wfRemPath], {
      input: JSON.stringify({ prompt: '/konoha fix auth', cwd: projDir, session_id: 'cc-rem-1' }),
      encoding: 'utf8',
      env: { ...hookEnv, COMMANDCODE_HOOK_EVENT: 'UserPromptSubmit' }
    });
    assert.strictEqual(cc1.status, 0);
    assert.ok(cc1.stdout.trim().length > 0, 'Turn 1 workflow_reminder must emit');
    const cc2 = spawnSync(process.execPath, [wfRemPath], {
      input: JSON.stringify({ prompt: 'follow up', cwd: projDir, session_id: 'cc-rem-1' }),
      encoding: 'utf8',
      env: { ...hookEnv, COMMANDCODE_HOOK_EVENT: 'UserPromptSubmit' }
    });
    assert.strictEqual(cc2.status, 0);
    assert.strictEqual(cc2.stdout.trim(), '', 'Steady-state Turn 2+ workflow_reminder must emit 0 B');
    console.log('✓ workflow_reminder one-shot Turn 1 -> 0 B Turn 2+ verified');

    // OpenCode, OMP & Pi keep systemPrompt byte-identical across Turn 1 -> Turn 2 -> Turn 3
    const openCodeSrc = buildOpenCodePluginSource();
    assert.ok(!openCodeSrc.includes('output.system.push'), 'OpenCode experimental.chat.system.transform must not mutate output.system mid-session');
    assert.ok(openCodeSrc.includes('konohaConsumeLiveReminder'), 'OpenCode must deliver one-shot reminder in chat.message');

    const prevCwd = process.cwd();
    try {
      for (const [label, src] of [['OMP', buildOmpBlockerExtensionSource()], ['Pi', buildPiBlockerExtensionSource()]] as const) {
        const clientCwd = path.join(tmpHome, `proj_${label.toLowerCase()}`);
        fs.mkdirSync(clientCwd, { recursive: true });
        process.chdir(clientCwd);
        const mod = loadTsModule(src, binDir, `${label.toLowerCase()}_cache.ts`);
        const handlers: Record<string, Array<(ev: unknown) => unknown>> = {};
        mod.default({
          registerCommand: () => {},
          sendUserMessage: () => {},
          on: (ev: string, fn: (e: unknown) => unknown) => {
            handlers[ev] = handlers[ev] || [];
            handlers[ev].push(fn);
          }
        });
        const fire = (ev: string, payload: unknown) => (handlers[ev] || []).map((fn) => fn(payload)).find((r) => r !== undefined) as Record<string, unknown> | undefined;
        const staticSys = 'Base system prompt v1';
        const r1 = fire('before_agent_start', { systemPrompt: staticSys, prompt: '/konoha build service' });
        assert.ok(r1 && !r1.systemPrompt && r1.message, `${label} Turn 1 must emit one-shot message without mutating systemPrompt`);
        const r2 = fire('before_agent_start', { systemPrompt: staticSys, prompt: 'next step' });
        assert.strictEqual(r2, undefined, `${label} Turn 2 steady state must return undefined (0 B) and preserve static systemPrompt`);
        const r3 = fire('before_agent_start', { systemPrompt: staticSys, prompt: 'another turn' });
        assert.strictEqual(r3, undefined, `${label} Turn 3 steady state must return undefined (0 B)`);
      }
    } finally {
      process.chdir(prevCwd);
    }
    console.log('✓ OpenCode, OMP, and Pi preserve static systemPrompt for KV prefix caching');
    console.log('\nAll test_hook_token_budget tests passed!');
  } finally {
    if (prevKonohaHome === undefined) delete process.env.KONOHA_HOME;
    else process.env.KONOHA_HOME = prevKonohaHome;
    rmSyncWithRetry(tmpHome, { recursive: true, force: true });
  }
}

runTests();
