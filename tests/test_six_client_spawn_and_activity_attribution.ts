#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * Regression suite for:
 *  1. 6-client subagent spawning (claude, commandcode, opencode, codex, cursor, omp),
 *     Claude transcript/settings model resolution & 404 fallback retry, structured
 *     stdout error propagation, object brief serialization (no [object Object]),
 *     PATH user-bin discovery, and native setup permissions.
 *  2. /activity non-genin specialist visibility: workspace-scoped transcript detection,
 *     Claude `Agent` tool recognition, sessionAgentOverride transitions across specialists,
 *     live child spawn heartbeats, and active_agent / active slice rendering.
 */

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const spawner = require(path.join(ROOT, 'dist', 'src', 'mcp', 'subagent_spawner.js'));
const harness = require(path.join(ROOT, 'dist', 'src', 'mcp', 'subagent_spawner_harness.js'));
const { executeNode } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'execute.js'));
const { saveWorkflowStatus } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'workflow_common.js'));
const claudeCode = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'claude_code.js'));
const claudeAgentFiles = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'claude_agent_files.js'));
const commandCode = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'command_code.js'));
const openCodeManager = require(path.join(ROOT, 'dist', 'src', 'opencode_manager.js'));
const codexManager = require(path.join(ROOT, 'dist', 'src', 'codex_manager.js'));
const ompTemplates = require(path.join(ROOT, 'dist', 'src', 'omp_templates.js'));
const deployInstaller = require(path.join(ROOT, 'dist', 'src', 'deploy_installer.js'));
const runtimeState = require('@konoha/kernel');
const liveActivity = require('@konoha/kernel');
const db = require(path.join(ROOT, 'dist', 'src', 'db.js'));
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { writeFakeCli } = require('./helpers/fake_cli.ts');
const { getLiveActivitySnapshot } = require(path.join(ROOT, 'dist', 'src', 'web', 'controllers', 'activity_controller.js'));

function makeMockBin(dir: string, name: string, body: string): string {
  return writeFakeCli(dir, name, { nodeScript: `'use strict';\n${body}\n` });
}

function terminateMcpChildTree(child: import('node:child_process').ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 3000 });
    } catch { /* fallback to child.kill below */ }
  }
  try { child.kill(); } catch { /* ignore */ }
}

async function callMcpSession(
  env: Record<string, string | undefined>,
  rootDir: string,
  calls: Array<{ name: string; arguments: Record<string, unknown> }>,
  // Windows cold npx extraction for aislop (11k+ files) plus retry can exceed 60s.
  timeoutMs: number = process.platform === 'win32' ? 240000 : 120000
): Promise<number> {
  const entry = path.join(ROOT, 'dist', 'src', 'file_tools_mcp.js');
  const expectedResponses = calls.length + 1;
  const lines = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'claude-code', version: '2.1' }, capabilities: {}, rootUri: pathToFileURL(rootDir).href } }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
    ...calls.map((c, idx) => JSON.stringify({ jsonrpc: '2.0', id: idx + 2, method: 'tools/call', params: c }))
  ].join('\n') + '\n';

  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const errOut: Buffer[] = [];
    let settled = false;
    let lingerTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupTimers = (): void => {
      clearTimeout(timer);
      if (lingerTimer) clearTimeout(lingerTimer);
    };
    const stderrText = (): string => Buffer.concat(errOut).toString('utf8').trim();
    const countCompleteResponses = (): number => {
      const text = Buffer.concat(out).toString('utf8');
      if (!text.endsWith('\n')) return 0;
      return text.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
    };
    const settleResolve = (code: number): void => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      resolve(code);
    };
    const settleReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      reject(err);
    };

    const timer = setTimeout(() => {
      terminateMcpChildTree(child);
      const parsed = Buffer.concat(out).toString('utf8').split(/\r?\n/).filter((l) => l.trim().length > 0).length;
      const errMsg = stderrText();
      settleReject(new Error(`MCP call timed out after ${timeoutMs}ms (received ${parsed}/${expectedResponses} responses)${errMsg ? `; stderr: ${errMsg.slice(-1000)}` : ''}`));
    }, timeoutMs);

    child.stdout.on('data', (d: Buffer) => {
      out.push(d);
      if (!settled && !lingerTimer && countCompleteResponses() >= expectedResponses) {
        try { child.stdin.end(); } catch { /* ignore */ }
        lingerTimer = setTimeout(() => {
          terminateMcpChildTree(child);
          settleResolve(0);
        }, 250);
      }
    });
    child.stderr.on('data', (d: Buffer) => errOut.push(d));
    child.on('error', (err: Error) => settleReject(err));
    child.on('close', (code: number | null) => {
      const parsed = Buffer.concat(out).toString('utf8').split(/\r?\n/).filter((l) => l.trim().length > 0).length;
      if (parsed < expectedResponses) {
        const errMsg = stderrText();
        settleReject(new Error(`Expected ${expectedResponses} responses, got ${parsed}${errMsg ? `; stderr: ${errMsg.slice(-1000)}` : ''}`));
      } else {
        settleResolve(code ?? 0);
      }
    });
    child.stdin.end(lines);
  });
}

async function runTests(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_6cli_attr_'));
  const fakeHome = path.join(tmpRoot, 'home');
  const projDir = path.join(tmpRoot, 'proj-alpha');
  const otherProjDir = path.join(tmpRoot, 'proj-beta');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(otherProjDir, { recursive: true });
  fs.writeFileSync(path.join(projDir, 'sample.txt'), 'line 1\nline 2\n', 'utf8');

  const origHome = process.env.HOME;
  const origUserProfile = process.env.USERPROFILE;
  const origClient = process.env.ACTIVE_CLIENT;
  const origKonohaClient = process.env.KONOHA_CLIENT;
  const origChildAgent = process.env.KONOHA_CHILD_AGENT;
  const origAgent = process.env.KONOHA_AGENT;
  const origDispatch = process.env.KONOHA_DISPATCH_AGENT;
  const origOpenBotProc = process.env.OPENBOT_AGENT_PROCESS;
  const origOpenBotName = process.env.OPENBOT_AGENT_NAME;
  const origAgyConv = process.env.ANTIGRAVITY_CONVERSATION_ID;
  const origAgyApp = process.env.ANTIGRAVITY_APP_DATA_DIR;

  try {
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    delete process.env.KONOHA_CHILD_AGENT;
    delete process.env.KONOHA_AGENT;
    delete process.env.KONOHA_DISPATCH_AGENT;
    delete process.env.OPENBOT_AGENT_PROCESS;
    delete process.env.OPENBOT_AGENT_NAME;
    delete process.env.ANTIGRAVITY_CONVERSATION_ID;
    delete process.env.ANTIGRAVITY_APP_DATA_DIR;

    // User bin PATH and client permission parity across 6 CLIs
    const mcpEntry = deployInstaller.buildKonohaFilesMcpEntry('claude');
    assert.ok(mcpEntry && mcpEntry.env.PATH.includes('.local') && mcpEntry.env.PATH.includes('.opencode') && mcpEntry.env.PATH.includes('.bun'),
      'MCP PATH env must include pnpm/opencode/bun user bin dirs');

    const ccSetup = commandCode.registerCommandCodePermissions(true, { home: fakeHome });
    assert.strictEqual(ccSetup, true);
    const ccSettings = JSON.parse(fs.readFileSync(path.join(fakeHome, '.commandcode', 'settings.json'), 'utf8'));
    assert.ok(ccSettings.allowedTools.includes('Task') && ccSettings.allowedTools.includes('write_file') && !ccSettings.allowedTools.includes('*'));

    const claudeSetup = claudeCode.ensureClaudeCodeSetup({ home: fakeHome, force: true, skipDetection: true, silent: true });
    assert.strictEqual(claudeSetup.ok, true);
    const claudeSettings = JSON.parse(fs.readFileSync(path.join(fakeHome, '.claude', 'settings.json'), 'utf8'));
    assert.ok(claudeSettings.allowedTools.includes('Agent') && claudeSettings.allowedTools.includes('Task') && claudeSettings.allowedTools.includes('Read'));
    const sanninMd = claudeAgentFiles.generateClaudeCodeSubagent({ name: 'sannin', description: 'router', instructions: 'Route work.', skills: [] });
    assert.ok(sanninMd.includes('  - Agent\n') && sanninMd.includes('  - Task\n'));

    // Stale OpenCode task:'deny' must upgrade to task:'allow' + external_directory:'allow' on primaries
    const ocCfgPath = path.join(fakeHome, '.config', 'opencode', 'opencode.json');
    fs.mkdirSync(path.dirname(ocCfgPath), { recursive: true });
    fs.writeFileSync(ocCfgPath, JSON.stringify({
      agent: { 'konoha-workflow': { permission: { task: 'deny' } }, build: { permission: { task: 'deny' } }, plan: { permission: { task: 'deny' } } }
    }), 'utf8');
    openCodeManager.registerOpenCodeMcp('node', path.join(ROOT, 'dist', 'src', 'file_tools_mcp.js'), true, { home: fakeHome });
    const ocJson = JSON.parse(fs.readFileSync(ocCfgPath, 'utf8'));
    assert.strictEqual(ocJson.agent['konoha-workflow'].permission.task, 'allow');
    assert.strictEqual(ocJson.agent['konoha-workflow'].permission.external_directory, 'allow');
    assert.strictEqual(ocJson.agent.build.permission.task, 'allow');
    assert.strictEqual(ocJson.agent.genin.permission.task, 'deny');

    const codexToml = codexManager.updateCodexTomlMcp('', 'node', path.join(ROOT, 'dist', 'src', 'file_tools_mcp.js'));
    assert.ok(codexToml.includes('multi_agent = true'), 'Codex features block must enable multi_agent');

    const ompGeninTools = ompTemplates.buildOmpSubagentTools({ name: 'genin' });
    assert.ok(ompGeninTools.includes('glob') && !ompGeninTools.includes('ls') && !ompGeninTools.includes('fetch'),
      'OMP read-only tools must use built-in glob and exclude non-existent ls/fetch');
    console.log('  ok   1. PATH bins & 6-client permission setups verified');

    // Headless CLI flag parity across 6 CLIs
    const codexRw = spawner.buildRawHarnessInvocation('codex', { agent: 'anbu', prompt: 'fix bug', readOnly: false });
    assert.ok(codexRw.args.includes('--sandbox') && codexRw.args.includes('workspace-write') && codexRw.args.includes('--skip-git-repo-check') && !codexRw.args.includes('--full-auto'));
    const ocRw = spawner.buildRawHarnessInvocation('opencode', { agent: 'anbu', prompt: 'fix bug', readOnly: false });
    assert.ok(ocRw.args.includes('--auto'));
    const ccRw = spawner.buildRawHarnessInvocation('commandcode', { agent: 'anbu', prompt: 'fix bug', readOnly: false });
    assert.ok(ccRw.args.includes('--trust') && ccRw.args.includes('--skip-onboarding') && ccRw.args.includes('--tools-all') && ccRw.args.includes('--permission-mode') && ccRw.args.includes('yolo'));
    const cursorRw = spawner.buildRawHarnessInvocation('cursor', { agent: 'anbu', prompt: 'fix bug', readOnly: false });
    assert.ok(cursorRw.args.includes('--approve-mcps') && cursorRw.args.includes('--trust') && cursorRw.args.includes('--force'));
    const ompRw = spawner.buildRawHarnessInvocation('omp', { agent: 'anbu', prompt: 'fix bug', readOnly: false });
    assert.ok(ompRw.args.includes('--auto-approve') && ompRw.args.includes('--approval-mode=yolo'));
    const ompRo = spawner.buildRawHarnessInvocation('omp', { agent: 'genin', prompt: 'scan', readOnly: true });
    assert.strictEqual(ompRo.args[ompRo.args.indexOf('--tools') + 1], 'read,grep,glob,find');
    const claudeRw = spawner.buildRawHarnessInvocation('claude', { agent: 'anbu', prompt: 'fix bug', readOnly: false });
    assert.strictEqual(claudeRw.args[claudeRw.args.indexOf('--permission-mode') + 1], 'acceptEdits');
    assert.ok(claudeRw.args.includes('--dangerously-skip-permissions'));
    const agyRw = spawner.buildRawHarnessInvocation('antigravity', { agent: 'anbu', prompt: 'fix bug', readOnly: false });
    assert.ok(agyRw.args.includes('--mode') && agyRw.args.includes('auto') && agyRw.args.includes('--dangerously-skip-permissions'));
    const agyRo = spawner.buildRawHarnessInvocation('antigravity', { agent: 'genin', prompt: 'scan', readOnly: true });
    assert.ok(agyRo.args.includes('--mode') && agyRo.args.includes('plan') && !agyRo.args.includes('--dangerously-skip-permissions'));
    const piRw = spawner.buildRawHarnessInvocation('pi', { agent: 'anbu', prompt: 'fix bug', readOnly: false });
    assert.ok(piRw.args.includes('--approve'));
    const piRo = spawner.buildRawHarnessInvocation('pi', { agent: 'genin', prompt: 'scan', readOnly: true });
    assert.ok(piRo.args.includes('--tools') && !piRo.args.includes('--approve'));
    console.log('  ok   2. Headless CLI flags verified for all 6 headless harnesses');

    // Claude session/settings model resolution, 404 fallback retry, structured JSON error, no [object Object]
    fs.writeFileSync(path.join(fakeHome, '.claude', 'settings.json'), JSON.stringify({
      model: 'opus',
      env: {
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'smd/deepseek-v4.1-flash-1017',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'smd/fallback-sonnet'
      }
    }), 'utf8');
    const claudeSlugDir = path.join(fakeHome, '.claude', 'projects', projDir.replace(/[^a-zA-Z0-9-]/g, '-'));
    fs.mkdirSync(claudeSlugDir, { recursive: true });
    fs.writeFileSync(path.join(claudeSlugDir, 'sess-1.jsonl'),
      JSON.stringify({ content: '<local-command-stdout>Set model to claude-bad-404</local-command-stdout>' }) + '\n',
      'utf8');

    const prevAnthropicModel = process.env.ANTHROPIC_MODEL;
    const prevKonohaClaudeModel = process.env.KONOHA_CLAUDE_MODEL;
    delete process.env.ANTHROPIC_MODEL;
    delete process.env.KONOHA_CLAUDE_MODEL;
    try {
      const resolvedModel = harness.resolveClaudeSessionModel({ projectPath: projDir, cwd: projDir });
      assert.strictEqual(resolvedModel, 'claude-bad-404');

      const retryMock = makeMockBin(tmpRoot, 'mock-claude-404', `
        const args = process.argv.slice(2);
        const mIdx = args.indexOf('--model');
        const model = mIdx !== -1 ? args[mIdx + 1] : '';
        const prompt = args[args.indexOf('-p') + 1] || '';
        if (prompt.includes('[object Object]')) {
          console.log(JSON.stringify({ is_error: true, error: 'Serialized object Object in prompt' }));
          process.exit(2);
        }
        if (model === 'claude-bad-404') {
          console.log(JSON.stringify({ is_error: true, api_error_status: 404, result: "There's an issue with the selected model (claude-bad-404)." }));
          process.exit(1);
        }
        console.log(JSON.stringify({ type: 'result', status: 'completed', summary: 'retried_with:' + model, model }));
      `);
      const retryRes = await spawner.spawnSubagent({
        agent: 'jonin', client: 'claude', task: 'Build UI', context: { goal: 'Landing page', stack: 'sveltekit' },
        projectPath: projDir, cwd: projDir, execute: true, harnessBin: retryMock
      });
      assert.strictEqual(retryRes.ok, true, `Expected 404 fallback retry to succeed: ${retryRes.error}`);
      assert.strictEqual(retryRes.summary, 'retried_with:smd/deepseek-v4.1-flash-1017');
    } finally {
      if (prevAnthropicModel !== undefined) process.env.ANTHROPIC_MODEL = prevAnthropicModel;
      else delete process.env.ANTHROPIC_MODEL;
      if (prevKonohaClaudeModel !== undefined) process.env.KONOHA_CLAUDE_MODEL = prevKonohaClaudeModel;
      else delete process.env.KONOHA_CLAUDE_MODEL;
    }

    // Structured JSON stdout error surface when stderr is empty & all models fail
    const alwaysFailMock = makeMockBin(tmpRoot, 'mock-claude-fail', `
      console.log(JSON.stringify({ is_error: true, api_error_status: 404, result: 'selected model (broken) missing' }));
      process.exit(1);
    `);
    const failRes = await spawner.spawnSubagent({
      agent: 'anbu', client: 'claude', task: 'Fix bug', projectPath: projDir, cwd: projDir,
      execute: true, model: 'broken', harnessBin: alwaysFailMock
    });
    assert.strictEqual(failRes.ok, false);
    assert.match(String(failRes.error || ''), /\[404\].*selected model \(broken\) missing/);

    // Object status.brief serialization in executeNode & Antigravity isolation
    const agyTaskDir = path.join(tmpRoot, 'agy-task');
    fs.mkdirSync(agyTaskDir, { recursive: true });
    const agyStatus = { phase: 'execute', client: 'antigravity', project_path: projDir, tasks: [{ id: 't1', agent: 'genin', status: 'pending' }] };
    saveWorkflowStatus(agyTaskDir, agyStatus);
    const agyOut = await executeNode({ taskDir: agyTaskDir, projectPath: projDir, client: 'antigravity', status: agyStatus });
    assert.strictEqual(agyOut.status.tasks[0].status, 'spawn_pending');
    console.log('  ok   3. Claude model resolution, 404 retry, stdout error surfacing, and Antigravity isolation verified');

    // Claude child worker keeps the parent session id (no unattributed child session)
    const prevConv = process.env.CLAUDE_CONVERSATION_ID;
    const prevSess = process.env.CLAUDE_CODE_SESSION_ID;
    process.env.CLAUDE_CONVERSATION_ID = 'parent-conv-42';
    process.env.CLAUDE_CODE_SESSION_ID = 'parent-sess-42';
    try {
      const claudeEnv = spawner.buildChildEnv('genin', projDir, projDir, 'claude');
      assert.strictEqual(claudeEnv.KONOHA_PARENT_SESSION_ID, 'parent-conv-42');
      assert.strictEqual(claudeEnv.CLAUDE_CONVERSATION_ID, undefined, 'Child must not inherit the parent Claude session id');
      assert.strictEqual(claudeEnv.CLAUDECODE, undefined, 'Nested Claude Code marker must be stripped');
      const piEnv = spawner.buildChildEnv('genin', projDir, projDir, 'pi');
      assert.strictEqual(piEnv.KONOHA_PARENT_SESSION_ID, undefined, 'Parent Claude session must not leak into non-Claude clients');
    } finally {
      if (prevConv === undefined) delete process.env.CLAUDE_CONVERSATION_ID; else process.env.CLAUDE_CONVERSATION_ID = prevConv;
      if (prevSess === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = prevSess;
    }

    // Konoha guarantees the Claude RTK Bash rewrite hook in settings.json
    const rtkSettings = path.join(fakeHome, '.claude', 'settings.json');
    fs.writeFileSync(rtkSettings, JSON.stringify({ hooks: { PreToolUse: [] } }), 'utf8');
    const rtkHookRes = claudeCode.registerClaudeCodeRtkHook(true, { home: fakeHome, settingsPath: rtkSettings });
    if (rtkHookRes.ok) {
      const rtkCfg = JSON.parse(fs.readFileSync(rtkSettings, 'utf8'));
      const hasRtkHook = (rtkCfg.hooks.PreToolUse || []).some((g: { hooks?: Array<{ command?: string }> }) =>
        (g.hooks || []).some((h) => h.command === 'rtk hook claude'));
      assert.strictEqual(hasRtkHook, true, 'Claude Bash RTK rewrite hook must be registered');
      claudeCode.registerClaudeCodeRtkHook(true, { home: fakeHome, settingsPath: rtkSettings });
      const rtkCfg2 = JSON.parse(fs.readFileSync(rtkSettings, 'utf8'));
      const count = (rtkCfg2.hooks.PreToolUse || []).filter((g: { hooks?: Array<{ command?: string }> }) =>
        (g.hooks || []).some((h) => h.command === 'rtk hook claude')).length;
      assert.strictEqual(count, 1, 'RTK hook registration must be idempotent');
    } else {
      assert.strictEqual(rtkHookRes.reason, 'rtk-not-installed');
    }
    console.log('  ok   4. Claude parent-session propagation and RTK hook registration verified');

    // Workspace-scoped detectActiveAgent + Agent tool block + foreign client isolation
    const clientDet = require(path.join(ROOT, 'dist', 'src', 'client_detection.js'));
    const staleTmpProj = path.join(fakeHome, '.claude', 'projects', '-tmp-konoha-bench-stale');
    const betaSubagents = path.join(fakeHome, '.claude', 'projects', otherProjDir.replace(/[^a-zA-Z0-9-]/g, '-'), 'sess-beta', 'subagents');
    fs.mkdirSync(staleTmpProj, { recursive: true });
    fs.mkdirSync(betaSubagents, { recursive: true });
    const futureSec = (Date.now() / 1000) + 5000;
    const staleFile = path.join(staleTmpProj, 'stale.jsonl');
    fs.writeFileSync(staleFile, JSON.stringify({ content: '[genin] active' }) + '\n', 'utf8');
    fs.utimesSync(staleFile, futureSec + 200, futureSec + 200);
    const nestedSubFile = path.join(betaSubagents, 'agent-123.jsonl');
    fs.writeFileSync(nestedSubFile, JSON.stringify({ content: '[genin] active' }) + '\n', 'utf8');
    fs.utimesSync(nestedSubFile, futureSec + 100, futureSec + 100);
    const betaTopFile = path.join(fakeHome, '.claude', 'projects', otherProjDir.replace(/[^a-zA-Z0-9-]/g, '-'), 'sess-beta.jsonl');
    fs.writeFileSync(betaTopFile, JSON.stringify({
      role: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'Agent', input: { subagent_type: 'jonin', prompt: 'build' } }] }
    }) + '\n', 'utf8');
    fs.utimesSync(betaTopFile, futureSec, futureSec);

    liveActivity.clearSessionAgentOverride();
    runtimeState.setWorkspaceRoot(otherProjDir);
    process.env.ACTIVE_CLIENT = 'claudecode';
    assert.strictEqual(clientDet.detectActiveAgent(), 'jonin', 'Must scope to beta workspace top-level transcript (Agent tool -> jonin), ignoring newer -tmp genin and nested subagents');

    process.env.ACTIVE_CLIENT = 'opencode';
    assert.strictEqual(clientDet.detectActiveAgent(), null, 'OpenCode without convId must never leak Claude/Antigravity genin transcripts');
    delete process.env.ACTIVE_CLIENT;
    delete process.env.KONOHA_CLIENT;
    console.log('  ok   5. Workspace-scoped detectActiveAgent & Agent tool block verified');

    // Multi-specialist MCP attribution & /activity multi-agent graph state
    const code = await callMcpSession({
      HOME: fakeHome, USERPROFILE: fakeHome, ACTIVE_CLIENT: 'claudecode', KONOHA_DB_PATH: process.env.KONOHA_DB_PATH
    }, projDir, [
      { name: 'get_skill', arguments: { name: 'genin-skill' } },
      // Scan only the fixture file: the assertion covers specialist attribution, and a
      // whole-tree scan is unbounded work that can outlast the client timeout on Windows.
      { name: 'anti_slop', arguments: { project_path: projDir, files: [path.join(projDir, 'sample.txt')] } },
      { name: 'get_skill', arguments: { name: 'anbu-skill' } },
      { name: 'read_file_range', arguments: { path: path.join(projDir, 'sample.txt'), start_line: 1, end_line: 2 } },
      { name: 'get_task_evidence', arguments: { task_id: 'nonexistent' } }
    ]);
    assert.strictEqual(code, 0);
    const conn = db.getConnection();
    try {
      const rows = conn.prepare('SELECT tool, agent FROM tool_calls ORDER BY id DESC LIMIT 5').all() as Array<{ tool: string; agent: string }>;
      const byTool = Object.fromEntries(rows.map((r) => [r.tool, r.agent]));
      assert.strictEqual(byTool.anti_slop, 'akatsuki', 'anti_slop after genin must attribute to akatsuki');
      assert.strictEqual(byTool.read_file_range, 'anbu', 'read_file_range after anbu-skill load must attribute to anbu');
      assert.strictEqual(byTool.get_task_evidence, 'kage', 'get_task_evidence must attribute to kage');

      // Active task with multiple in_progress slice specialists lights all working specialists in /activity
      const nowIso = new Date().toISOString();
      conn.prepare(`
        INSERT OR REPLACE INTO sdlc_tasks (id, description, status, project_path, evidence, client, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'task-multi-spec',
        'Multi specialist build',
        'in_progress',
        projDir,
        JSON.stringify({
          active_agent: 'jonin',
          todos: [
            { id: 's1', agent: 'anbu', status: 'in_progress' },
            { id: 's2', agent: 'akatsuki', status: 'running' },
            { id: 's3', agent: 'tokubetsu-jonin', status: 'completed' }
          ]
        }),
        'codex',
        new Date(Date.now() + 2000).toISOString(),
        new Date(Date.now() + 2000).toISOString()
      );
    } finally {
      conn.close();
    }

    const snap = getLiveActivitySnapshot({ windowMinutes: 60, limit: 60 });
    for (const activeId of ['jonin', 'anbu', 'akatsuki']) {
      const node = snap.graph.nodes.find((n: { id: string }) => n.id === `agent:${activeId}`);
      assert.ok(node && node.active === true, `/activity must show @${activeId} active for active multi-specialist task`);
    }
    const completedSliceNode = snap.graph.nodes.find((n: { id: string }) => n.id === 'agent:tokubetsu-jonin');
    assert.strictEqual(Boolean(completedSliceNode?.active), false, 'Completed specialist slice must stay inactive');

    // Security & scoping regressions: non-path fixture dirs stay visible beside matched workspace slugs,
    // and unauthenticated tool_dispatch / MCP overrides never elevate to @akatsuki.
    const profilesMod = require(path.join(ROOT, 'dist', 'src', 'client_detection_profiles.js'));
    const toolDispatchMod = require(path.join(ROOT, 'dist', 'src', 'mcp', 'tool_dispatch.js'));
    const synthDir = path.join(fakeHome, '.claude', 'projects', 'konoha-claude-attribution-test');
    fs.mkdirSync(synthDir, { recursive: true });
    const scopedWithSynth = profilesMod.resolveScopedProjectBrainDirs(path.join(fakeHome, '.claude', 'projects'), 'claudecode', otherProjDir);
    assert.ok(scopedWithSynth.includes(synthDir), 'resolveScopedProjectBrainDirs must retain non-path test fixture dirs alongside matched workspace slugs');
    assert.ok(!scopedWithSynth.includes(staleTmpProj), 'resolveScopedProjectBrainDirs must continue excluding foreign path slugs');

    liveActivity.clearSessionAgentOverride();
    const prevActiveClient = process.env.ACTIVE_CLIENT;
    process.env.ACTIVE_CLIENT = 'claudecode';
    const prevWsRoot = runtimeState.getWorkspaceRoot();
    runtimeState.setWorkspaceRoot(projDir);
    const unauthSkill = JSON.parse(toolDispatchMod.executeToolSync('get_skill', { name: 'akatsuki-skill', agent: 'akatsuki' }));
    assert.strictEqual(unauthSkill.code, 'SKILL_AUTHORIZATION_DENIED', 'Unauthenticated get_skill must not elevate to @akatsuki');
    const unauthLab = JSON.parse(toolDispatchMod.executeToolSync('akatsuki', { workflow_type: 'red_team', authorized: true, target: '127.0.0.1' }));
    assert.strictEqual(unauthLab.code, 'SKILL_AUTHORIZATION_DENIED', 'Unauthenticated akatsuki delegation must not self-elevate from tool name');
    runtimeState.setWorkspaceRoot(prevWsRoot);
    if (prevActiveClient === undefined) delete process.env.ACTIVE_CLIENT; else process.env.ACTIVE_CLIENT = prevActiveClient;

    await callMcpSession({
      HOME: fakeHome, USERPROFILE: fakeHome, ACTIVE_CLIENT: 'claudecode', KONOHA_DB_PATH: process.env.KONOHA_DB_PATH
    }, projDir, [
      { name: 'get_skill', arguments: { name: 'akatsuki-skill' } },
      { name: 'read_file_range', arguments: { path: path.join(projDir, 'sample.txt'), start_line: 1, end_line: 2 } }
    ]);
    const postAuthConn = db.getConnection();
    try {
      const lastRead = postAuthConn.prepare("SELECT agent FROM tool_calls WHERE tool = 'read_file_range' ORDER BY id DESC LIMIT 1").get() as { agent?: string } | undefined;
      assert.notStrictEqual(lastRead?.agent, 'akatsuki', 'Unauthenticated MCP get_skill(akatsuki-skill) must not elevate subsequent session attribution to @akatsuki');
    } finally {
      postAuthConn.close();
    }
    console.log('  ok   6. Multi-specialist MCP attribution & /activity visibility verified');

    // A long scanner call must not block the event loop for other JSON-RPC calls:
    // before the async scan path, `anti_slop` used spawnSync, so the short
    // `get_skill` reply could not be written until the whole scan finished
    // (which exceeded the client timeout on Windows).
    const arrivalOrder = await new Promise<number[]>((resolve, reject) => {
      const probeTimeoutMs = process.platform === 'win32' ? 240000 : 120000;
      const child = spawn(process.execPath, [path.join(ROOT, 'dist', 'src', 'file_tools_mcp.js')], {
        env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, ACTIVE_CLIENT: 'claudecode', KONOHA_DB_PATH: process.env.KONOHA_DB_PATH },
        stdio: ['pipe', 'pipe', 'pipe']
      });
      const answered: number[] = [];
      let buf = '';
      const timer = setTimeout(() => { terminateMcpChildTree(child); reject(new Error(`concurrency probe timed out after ${probeTimeoutMs}ms`)); }, probeTimeoutMs);
      child.stdout.on('data', (d: Buffer) => {
        buf += d.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const id = (JSON.parse(line) as { id?: number }).id;
            if (typeof id === 'number') answered.push(id);
          } catch { /* partial line */ }
          if (answered.length === 3) {
            clearTimeout(timer);
            terminateMcpChildTree(child);
            resolve(answered);
          }
        }
      });
      child.on('error', reject);
      child.stdin.end([
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', clientInfo: { name: 'c', version: '1' }, capabilities: {}, rootUri: pathToFileURL(projDir).href } }),
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'anti_slop', arguments: { project_path: projDir, files: [path.join(projDir, 'sample.txt')] } } }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_skill', arguments: { name: 'genin-skill' } } })
      ].join('\n') + '\n');
    });
    assert.ok(
      arrivalOrder.indexOf(3) < arrivalOrder.indexOf(2),
      `get_skill must answer before the slow anti_slop scan; arrival order was ${arrivalOrder.join(',')}`
    );
    console.log(`  ok   7. anti_slop does not starve the MCP event loop (reply order ${arrivalOrder.join(',')})`);

    // Concurrent interleaved 8-harness attribution, unattributed fallback, and /activity normalization
    const { createMcpSession } = require(path.join(ROOT, 'dist', 'src', 'file_tools_mcp.js'));
    const { normalizeClientId } = require(path.join(ROOT, 'dist', 'src', 'web', 'controllers', 'activity_helpers.js'));
    assert.strictEqual(normalizeClientId(''), 'unattributed');
    assert.strictEqual(normalizeClientId('unknown'), 'unattributed');
    assert.strictEqual(normalizeClientId('default'), 'unattributed');
    assert.strictEqual(normalizeClientId(null), 'unattributed');
    assert.strictEqual(normalizeClientId('custom-ide-mcp'), 'custom-ide-mcp');
    assert.strictEqual(normalizeClientId('oh-my-pi'), 'omp');

    process.env.ACTIVE_CLIENT = 'antigravity';
    process.env.ANTIGRAVITY_CONVERSATION_ID = 'agy-leak-guard';
    const harnessSpecs: Array<{ name: string | undefined; expected: string }> = [
      { name: 'antigravity', expected: 'antigravity' },
      { name: 'cursor', expected: 'cursor' },
      { name: 'claude-code', expected: 'claudecode' },
      { name: 'opencode', expected: 'opencode' },
      { name: 'commandcode', expected: 'commandcode' },
      { name: 'codex-mcp-client', expected: 'codex' },
      { name: 'pi', expected: 'pi' },
      { name: 'oh-my-pi', expected: 'omp' }
    ];
    const concurrentSessions: Array<{ expected: string; sess: ReturnType<typeof createMcpSession> }> = [];
    for (let i = 0; i < harnessSpecs.length; i += 1) {
      const spec = harnessSpecs[i];
      const sess = createMcpSession({ syncGlobals: false });
      await sess.handleRequest({
        jsonrpc: '2.0',
        id: 100 + i,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          clientInfo: spec.name ? { name: spec.name } : {},
          workspaceRoot: projDir
        }
      });
      assert.strictEqual(sess.getConnectionState().activeClient, spec.expected);
      concurrentSessions.push({ expected: spec.expected, sess });
    }
    for (const k of Object.keys(process.env)) {
      if (/^(ACTIVE_CLIENT|KONOHA_CLIENT|ANTIGRAVITY_|AGY_|CLAUDE|CURSOR_|CODEX_|PI_|OMP_|OPENCODE_|COMMANDCODE_)/.test(k)) {
        delete process.env[k];
      }
    }
    const unattrSess = createMcpSession({ syncGlobals: false });
    await unattrSess.handleRequest({
      jsonrpc: '2.0',
      id: 199,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', clientInfo: {}, workspaceRoot: projDir }
    });
    assert.strictEqual(unattrSess.getConnectionState().activeClient, 'unattributed');
    concurrentSessions.push({ expected: 'unattributed', sess: unattrSess });

    const sampleTarget = path.join(projDir, 'sample.txt');
    const callResults = await Promise.all(
      concurrentSessions.map((entry, idx) => entry.sess.handleRequest({
        jsonrpc: '2.0',
        id: 200 + idx,
        method: 'tools/call',
        params: { name: 'file_info', arguments: { path: sampleTarget } }
      }))
    );
    for (const callRes of callResults) {
      assert.ok(callRes && !callRes.error, `Concurrent file_info call failed: ${JSON.stringify(callRes)}`);
    }

    const dbConn8 = db.getConnection();
    try {
      const recentFileInfo = dbConn8.prepare(
        "SELECT client FROM tool_calls WHERE tool = 'file_info' ORDER BY id DESC LIMIT 9"
      ).all() as Array<{ client: string }>;
      const seenClients = recentFileInfo.map((r) => r.client);
      for (const expectedClient of ['antigravity', 'cursor', 'claudecode', 'opencode', 'commandcode', 'codex', 'pi', 'omp', 'unattributed']) {
        assert.ok(seenClients.includes(expectedClient), `Missing concurrent file_info attribution for ${expectedClient}; saw=${seenClients.join(',')}`);
      }
      assert.strictEqual(
        seenClients.filter((c) => c === 'antigravity').length,
        1,
        `Exactly 1 concurrent file_info row may attribute to antigravity; saw=${seenClients.join(',')}`
      );
      const sessRows = dbConn8.prepare('SELECT session_id, client FROM active_sessions').all() as Array<{ session_id: string; client: string }>;
      assert.ok(sessRows.some((r) => r.client === 'codex' && r.session_id !== 'agy-leak-guard'), 'Codex session must not inherit ANTIGRAVITY_CONVERSATION_ID');
      assert.ok(sessRows.some((r) => r.client === 'unattributed'), 'Empty clientInfo without env must persist unattributed session');
    } finally {
      dbConn8.close();
    }
    const snap8 = getLiveActivitySnapshot({ windowMinutes: 60, limit: 80 });
    const recentCallClients = new Set((snap8.recent_calls || []).map((c: { client: string }) => c.client));
    assert.ok(recentCallClients.has('unattributed') && recentCallClients.has('codex') && recentCallClients.has('opencode'), 'Snapshot must preserve per-client and unattributed calls');
    console.log('  ok   8. Concurrent 8-harness attribution, session non-leakage, and unattributed fallback verified');

    console.log('\nAll 6-client spawn and /activity attribution regression checks passed.');
  } finally {
    if (origHome === undefined) delete process.env.HOME; else process.env.HOME = origHome;
    if (origUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = origUserProfile;
    if (origClient === undefined) delete process.env.ACTIVE_CLIENT; else process.env.ACTIVE_CLIENT = origClient;
    if (origKonohaClient === undefined) delete process.env.KONOHA_CLIENT; else process.env.KONOHA_CLIENT = origKonohaClient;
    if (origChildAgent === undefined) delete process.env.KONOHA_CHILD_AGENT; else process.env.KONOHA_CHILD_AGENT = origChildAgent;
    if (origAgent === undefined) delete process.env.KONOHA_AGENT; else process.env.KONOHA_AGENT = origAgent;
    if (origDispatch === undefined) delete process.env.KONOHA_DISPATCH_AGENT; else process.env.KONOHA_DISPATCH_AGENT = origDispatch;
    if (origOpenBotProc === undefined) delete process.env.OPENBOT_AGENT_PROCESS; else process.env.OPENBOT_AGENT_PROCESS = origOpenBotProc;
    if (origOpenBotName === undefined) delete process.env.OPENBOT_AGENT_NAME; else process.env.OPENBOT_AGENT_NAME = origOpenBotName;
    if (origAgyConv === undefined) delete process.env.ANTIGRAVITY_CONVERSATION_ID; else process.env.ANTIGRAVITY_CONVERSATION_ID = origAgyConv;
    if (origAgyApp === undefined) delete process.env.ANTIGRAVITY_APP_DATA_DIR; else process.env.ANTIGRAVITY_APP_DATA_DIR = origAgyApp;
    rmSyncWithRetry(tmpRoot, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});
