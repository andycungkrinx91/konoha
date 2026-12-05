#!/usr/bin/env node
'use strict';

/**
 * Regression suite for 8-harness subagent delegation parity and Cursor zero-shim bootstrap:
 *  1. Binary fallback discovery (`cursor`: `cursor-agent`/`agent`, `commandcode`: `command-code`/`commandcode`, `antigravity`: `agy`/`antigravity`).
 *  2. Headless CLI flag parity & read-only enforcement across all 8 clients (`buildRawHarnessInvocation`).
 *  3. Child env isolation/propagation: Claude nesting env removal (`CLAUDECODE`), OpenCode `OPENCODE_CONFIG_CONTENT` `mode:all` merge, `KONOHA_TASK_DIR`/`KONOHA_TASK_ID`/`KONOHA_DISPATCH_ID`.
 *  4. Real `executeNode` + `reviewNode` delegation across all 8 harnesses (plus bare `pi` `cli_fallback` visibility when `spawn_directive` is null).
 *  5. Zero-shim `cursor_bootstrap.ts` and `copyCursorHelperScripts` resolution under `~/.konoha/dist/src/`.
 */

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const {
  buildChildEnv,
  buildHarnessCommand,
  buildRawHarnessInvocation,
  resolveHarnessBinary,
  spawnSubagent,
  validateSpawnCapability
} = require(path.join(ROOT, 'dist', 'src', 'mcp', 'subagent_spawner.js'));
const { executeNode } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'execute.js'));
const { reviewNode } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'langgraph', 'nodes', 'review.js'));
const { saveWorkflowStatus } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'workflow_common.js'));
const { copyCursorHelperScripts } = require(path.join(ROOT, 'dist', 'src', 'cursor_manager.js'));

function makeMockBin(dir: string, name: string, body: string): string {
  const src = `#!/usr/bin/env node\n'use strict';\n${body}\n`;
  if (process.platform === 'win32') {
    const jsPath = path.join(dir, `${name}.js`);
    fs.writeFileSync(jsPath, src.replace(/^#![^\n]*\n/, ''), 'utf8');
    const cmdPath = path.join(dir, `${name}.cmd`);
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "%~dp0${name}.js" %*\r\n`, 'utf8');
    return cmdPath;
  }
  const binPath = path.join(dir, name);
  fs.writeFileSync(binPath, src, 'utf8');
  fs.chmodSync(binPath, 0o755);
  return binPath;
}

async function runTests(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-8harness-reg-'));
  const origHome = process.env.HOME;
  const origUserProfile = process.env.USERPROFILE;
  const origPath = process.env.PATH;
  const origClient = process.env.ACTIVE_CLIENT;
  const origClaudeCode = process.env.CLAUDECODE;
  const origClaudeEntry = process.env.CLAUDE_CODE_ENTRYPOINT;
  const origOpenCodeCfg = process.env.OPENCODE_CONFIG_CONTENT;
  const origAutoSpawn = process.env.KONOHA_AUTO_SPAWN;

  try {
    // Alias binary fallback discovery
    const cursorAliasDir = path.join(tmpRoot, 'bin-cursor-alias');
    const ccAliasDir = path.join(tmpRoot, 'bin-cc-alias');
    const agyAliasDir = path.join(tmpRoot, 'bin-agy-alias');
    for (const d of [cursorAliasDir, ccAliasDir, agyAliasDir]) fs.mkdirSync(d, { recursive: true });
    makeMockBin(cursorAliasDir, 'agent', 'console.log("{}")');
    makeMockBin(ccAliasDir, 'commandcode', 'console.log("{}")');
    makeMockBin(agyAliasDir, 'antigravity', 'console.log("{}")');

    assert.strictEqual(resolveHarnessBinary('cursor', cursorAliasDir)?.bin, 'agent');
    assert.strictEqual(validateSpawnCapability('cursor', { execute: true, pathEnv: cursorAliasDir }).ok, true);
    assert.strictEqual(resolveHarnessBinary('commandcode', ccAliasDir)?.bin, 'commandcode');
    assert.strictEqual(validateSpawnCapability('commandcode', { execute: true, pathEnv: ccAliasDir }).ok, true);
    assert.strictEqual(resolveHarnessBinary('antigravity', agyAliasDir)?.bin, 'antigravity');
    console.log('  ok   binary fallback resolves agent, commandcode, and antigravity aliases');

    // Headless CLI flag & read-only enforcement across all 8 harnesses
    const checks: Array<[string, string[], string[]]> = [
      ['antigravity', ['--output-format', 'json', '--mode', 'plan'], ['--output-format', 'json']],
      ['cursor', ['--output-format', 'json', '--mode', 'plan'], ['--output-format', 'json']],
      ['commandcode', ['--output-format', 'json', '--permission-mode', 'plan'], ['--output-format', 'json']],
      ['claude', ['--output-format', 'json', '--disallowedTools', '--permission-mode', 'plan', '--append-system-prompt'], ['--output-format', 'json', '--append-system-prompt']],
      ['codex', ['exec', '--json', '--sandbox', 'read-only'], ['exec', '--json']],
      ['opencode', ['run', '--format', 'json', '--agent', 'genin'], ['run', '--format', 'json', '--agent', 'anbu']],
      ['omp', ['-p', '--mode', 'json', '--no-session', '--append-system-prompt'], ['-p', '--mode', 'json', '--no-session']],
      ['pi', ['-p', '--mode', 'json', '--no-session', '--append-system-prompt', '--tools', 'read,grep,find,ls'], ['-p', '--mode', 'json', '--no-session']]
    ];
    for (const [client, roFlags, rwFlags] of checks) {
      const ro = buildRawHarnessInvocation(client, { agent: 'genin', prompt: 'audit slice', readOnly: true });
      assert.ok(ro, `Missing read-only invocation for ${client}`);
      for (const flag of roFlags) assert.ok(ro.args.includes(flag), `${client} read-only args missing "${flag}": ${ro.args.join(' ')}`);

      const rw = buildRawHarnessInvocation(client, { agent: 'anbu', prompt: 'fix slice', readOnly: false });
      assert.ok(rw, `Missing writable invocation for ${client}`);
      for (const flag of rwFlags) assert.ok(rw.args.includes(flag), `${client} writable args missing "${flag}": ${rw.args.join(' ')}`);
    }
    assert.ok(buildHarnessCommand('omp', { agent: 'genin', prompt: 'slice' }));
    console.log('  ok   all 8 harnesses emit structured JSON & read-only CLI flags');

    // Env isolation & context propagation
    process.env.CLAUDECODE = '1';
    process.env.CLAUDE_CODE_ENTRYPOINT = 'cli';
    const claudeEnv = buildChildEnv('anbu', tmpRoot, tmpRoot, 'claude', {
      taskDir: path.join(tmpRoot, 't1'),
      taskId: 'slice_7',
      dispatchId: 'disp_9'
    });
    assert.strictEqual(claudeEnv.CLAUDECODE, undefined, 'Claude child spawn must strip CLAUDECODE nesting guard');
    assert.strictEqual(claudeEnv.CLAUDE_CODE_ENTRYPOINT, undefined, 'Claude child spawn must strip CLAUDE_CODE_ENTRYPOINT');
    assert.strictEqual(claudeEnv.KONOHA_TASK_DIR, path.join(tmpRoot, 't1'));
    assert.strictEqual(claudeEnv.KONOHA_TASK_ID, 'slice_7');
    assert.strictEqual(claudeEnv.KONOHA_DISPATCH_ID, 'disp_9');
    assert.strictEqual(claudeEnv.KONOHA_CLIENT, 'claudecode');

    process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ theme: 'dark', agent: { genin: { model: 'custom' } } });
    const ocEnv = buildChildEnv('genin', tmpRoot, tmpRoot, 'opencode');
    const ocParsed = JSON.parse(String(ocEnv.OPENCODE_CONFIG_CONTENT));
    assert.strictEqual(ocParsed.theme, 'dark', 'Existing OPENCODE_CONFIG_CONTENT keys must be preserved');
    assert.strictEqual(ocParsed.agent.genin.model, 'custom');
    assert.strictEqual(ocParsed.agent.genin.mode, 'all', 'OpenCode headless spawn must override mode:"subagent" to "all"');

    // Mock execute with full context propagation
    const allBinDir = path.join(tmpRoot, 'all-bins');
    const projDir = path.join(tmpRoot, 'project');
    const mockHome = path.join(tmpRoot, 'home');
    fs.mkdirSync(allBinDir, { recursive: true });
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(mockHome, { recursive: true });
    process.env.HOME = mockHome;
    process.env.USERPROFILE = mockHome;
    process.env.KONOHA_DB_PATH = path.join(tmpRoot, 'reg8.db');

    const childBody = `
      const argvText = process.argv.slice(2).join('\\n');
      console.log(JSON.stringify({
        type: 'result',
        status: 'completed',
        summary: JSON.stringify({
          agent: process.env.KONOHA_CHILD_AGENT,
          client: process.env.KONOHA_CHILD_CLIENT,
          taskDir: process.env.KONOHA_TASK_DIR,
          taskId: process.env.KONOHA_TASK_ID,
          prompt: argvText
        })
      }));
    `;
    for (const binName of ['claude', 'codex', 'opencode', 'omp', 'agent', 'commandcode', 'agy', 'pi']) {
      makeMockBin(allBinDir, binName, childBody);
    }

    const richSpawn = await spawnSubagent({
      agent: 'anbu',
      client: 'cursor',
      task: 'Implement token guard',
      context: 'Auth middleware refactor',
      skills: ['anbu-skill'],
      projectPath: projDir,
      cwd: projDir,
      taskDir: path.join(tmpRoot, 'td_rich'),
      taskId: 'slice_rich',
      dispatchId: 'disp_rich',
      execute: true,
      harnessBin: path.join(allBinDir, process.platform === 'win32' ? 'agent.cmd' : 'agent')
    });
    assert.strictEqual(richSpawn.ok, true);
    const richMeta = JSON.parse(String(richSpawn.summary));
    assert.strictEqual(richMeta.taskId, 'slice_rich');
    assert.strictEqual(richMeta.taskDir, path.join(tmpRoot, 'td_rich'));
    assert.ok(richMeta.prompt.includes('anbu-skill'), 'Headless prompt must carry routed skills');
    assert.ok(richMeta.prompt.includes('Auth middleware refactor'), 'Headless prompt must carry task context');
    console.log('  ok   env isolation and task context propagation verified');

    // executeNode & reviewNode across all 8 harnesses + bare pi cli_fallback preservation
    const nodeDir = path.dirname(process.execPath);
    process.env.PATH = `${allBinDir}${path.delimiter}${nodeDir}${path.delimiter}${origPath || ''}`;
    process.env.KONOHA_AUTO_SPAWN = '1';
    for (const client of ['cursor', 'claude', 'opencode', 'commandcode', 'codex', 'pi', 'omp']) {
      process.env.ACTIVE_CLIENT = client;
      const tDir = path.join(tmpRoot, `exec_${client}`);
      fs.mkdirSync(tDir, { recursive: true });
      const status = { phase: 'execute', client, project_path: projDir, tasks: [{ id: 't1', agent: 'genin', task: 'Inspect module', status: 'pending' }] };
      saveWorkflowStatus(tDir, status);
      const execOut = await executeNode({ taskDir: tDir, projectPath: projDir, client, status });
      assert.strictEqual(execOut.status.tasks[0].status, 'completed', `${client} executeNode must complete with mock binary`);
      assert.strictEqual(execOut.status.tasks[0].result.child_execution_verified, true, `${client} must verify child execution`);
    }

    process.env.ACTIVE_CLIENT = 'antigravity';
    const agyDir = path.join(tmpRoot, 'exec_agy');
    fs.mkdirSync(agyDir, { recursive: true });
    const agyStatus = { phase: 'execute', client: 'antigravity', project_path: projDir, tasks: [{ id: 't1', agent: 'genin', task: 'Inspect module', status: 'pending' }] };
    saveWorkflowStatus(agyDir, agyStatus);
    const agyOut = await executeNode({ taskDir: agyDir, projectPath: projDir, client: 'antigravity', status: agyStatus });
    assert.strictEqual(agyOut.status.tasks[0].status, 'spawn_pending', 'Antigravity must remain directive_only by default');

    // Bare pi with unavailable native/CLI execution must retain cli_fallback and surface in reviewNode
    const emptyBinDir = path.join(tmpRoot, 'empty-bins');
    fs.mkdirSync(emptyBinDir, { recursive: true });
    process.env.PATH = process.platform === 'win32' ? emptyBinDir : `${emptyBinDir}${path.delimiter}${nodeDir}`;
    process.env.ACTIVE_CLIENT = 'pi';
    const barePiDir = path.join(tmpRoot, 'exec_bare_pi');
    fs.mkdirSync(barePiDir, { recursive: true });
    const piStatus = { phase: 'execute', client: 'pi', project_path: projDir, tasks: [{ id: 't_pi', agent: 'anbu', task: 'Patch endpoint', status: 'pending' }] };
    saveWorkflowStatus(barePiDir, piStatus);
    const piExec = await executeNode({
      taskDir: barePiDir,
      projectPath: projDir,
      client: 'pi',
      status: piStatus,
      subagentSpawner: async () => ({
        ok: false,
        error_code: 'HARNESS_BINARY_NOT_FOUND',
        cli_fallback: `node ${path.join(ROOT, 'dist', 'bin', 'cli.js')} run-agent --agent anbu --client pi --execute`
      })
    });
    assert.strictEqual(piExec.status.tasks[0].status, 'spawn_pending');
    assert.ok(piExec.status.tasks[0].result.cli_fallback, 'Bare pi without binary must retain cli_fallback');
    const piRev = await reviewNode({ taskDir: barePiDir, projectPath: projDir, status: piExec.status });
    assert.ok(Array.isArray(piRev.spawn_pending) && piRev.spawn_pending.length === 1, 'reviewNode must not drop spawn_pending when spawn_directive is null');
    assert.ok(piRev.spawn_pending[0].cli_fallback, 'reviewNode spawn_pending entry must surface cli_fallback');
    console.log('  ok   8-harness executeNode & reviewNode delegation parity verified');

    // Cursor zero-shim dist/src bootstrap & copyCursorHelperScripts
    const cursorHome = path.join(tmpRoot, 'cursor-zero-shim-home');
    const distSrcDir = path.join(cursorHome, '.konoha', 'dist', 'src');
    fs.mkdirSync(distSrcDir, { recursive: true });
    fs.writeFileSync(path.join(distSrcDir, 'file_tools_launcher.js'), '// launcher\n', 'utf8');
    fs.writeFileSync(path.join(distSrcDir, 'file_tools_mcp.js'), '// mcp\n', 'utf8');
    fs.writeFileSync(path.join(distSrcDir, 'server.js'), '// server\n', 'utf8');

    const copied = copyCursorHelperScripts(cursorHome);
    assert.strictEqual(copied, true, 'copyCursorHelperScripts must succeed');
    const copiedDest = path.join(distSrcDir, 'cursor_bootstrap.js');
    assert.ok(fs.existsSync(copiedDest), 'cursor_bootstrap.js must deploy into ~/.konoha/dist/src/');
    assert.strictEqual(fs.existsSync(path.join(cursorHome, '.konoha', 'cursor_bootstrap.js')), false, 'Legacy root ~/.konoha/cursor_bootstrap.js must not be written');

    const bootRun = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'src', 'cursor_bootstrap.js')], {
      input: '',
      encoding: 'utf8',
      env: { ...process.env, HOME: cursorHome, USERPROFILE: cursorHome }
    });
    assert.strictEqual(bootRun.status, 0, `cursor_bootstrap failed: ${bootRun.stderr}`);
    const cursorMcp = JSON.parse(fs.readFileSync(path.join(cursorHome, '.cursor', 'mcp.json'), 'utf8'));
    assert.ok(cursorMcp.mcpServers && cursorMcp.mcpServers.konoha, 'cursor_bootstrap must register konoha MCP under zero-shim dist/src layout');
    assert.strictEqual(
      cursorMcp.mcpServers.konoha.args[0],
      path.join(cursorHome, '.konoha', 'dist', 'src', 'file_tools_launcher.js'),
      'cursor_bootstrap konoha MCP entry must point to dist/src/file_tools_launcher.js'
    );
    console.log('  ok   cursor_bootstrap and copyCursorHelperScripts use dist/src without root shims');
  } finally {
    if (origHome === undefined) delete process.env.HOME; else process.env.HOME = origHome;
    if (origUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = origUserProfile;
    if (origPath === undefined) delete process.env.PATH; else process.env.PATH = origPath;
    if (origClient === undefined) delete process.env.ACTIVE_CLIENT; else process.env.ACTIVE_CLIENT = origClient;
    if (origClaudeCode === undefined) delete process.env.CLAUDECODE; else process.env.CLAUDECODE = origClaudeCode;
    if (origClaudeEntry === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT; else process.env.CLAUDE_CODE_ENTRYPOINT = origClaudeEntry;
    if (origOpenCodeCfg === undefined) delete process.env.OPENCODE_CONFIG_CONTENT; else process.env.OPENCODE_CONFIG_CONTENT = origOpenCodeCfg;
    if (origAutoSpawn === undefined) delete process.env.KONOHA_AUTO_SPAWN; else process.env.KONOHA_AUTO_SPAWN = origAutoSpawn;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  console.log('\nAll test_v2_2_26_8harness_delegation_and_cursor_bootstrap checks passed!');
}

runTests().catch((err) => {
  console.error('8-harness delegation & cursor bootstrap regression suite FAILED:', err);
  process.exitCode = 1;
});
