#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const REPO_ROOT = path.resolve(__dirname, '..');
const { buildOmpBlockerExtensionSource } = require('../dist/src/omp_blocker_template');
const { buildPiBlockerExtensionSource } = require('../dist/src/pi_blocker_template');
const ompManager = require('../dist/src/omp_manager');
const piManager = require('../dist/src/pi_manager');
const opencodeManager = require('../dist/src/opencode_manager');
const { buildOpenCodePluginSource } = require('../dist/src/opencode_plugin_template');
const codexManager = require('../dist/src/codex_manager');
const codexHelpers = require('../dist/src/codex_manager_helpers');
const { GENIN_BLOCKED_TOOLS } = require('../dist/src/mcp/genin_guard');
const kernel = require('@konoha/kernel');
const guardrail = require('../dist/src/project_konoha_mcp_guardrail');

function mkTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function loadGeneratedTsExtension(source: string, tmpDir: string, fileName: string) {
  // Replace external @oh-my-pi / @earendil-works imports with no-op stubs so the
  // generated TypeScript extension can execute directly under Node 24's native TS loader.
  const runnable = source
    .replace(/^import type .*$/gm, '')
    .replace(/^import \{ DefaultResourceLoader \} from .*$/gm, 'const DefaultResourceLoader: any = undefined;');
  const filePath = path.join(tmpDir, fileName);
  fs.writeFileSync(filePath, runnable, 'utf8');
  delete require.cache[require.resolve(filePath)];
  const mod = require(filePath);
  return mod.default || mod;
}

// ============================================================================
// OMP & Pi blocker false activation & missed /@<ninja> + OMP glob
// ============================================================================

test('1. OMP blocker avoids false activation, activates on /@<ninja>/@konoha, and blocks glob', () => {
  const tmp = mkTmp('konoha-omp-blocker-');
  const prevHome = process.env.KONOHA_HOME;
  const prevManaged = process.env.KONOHA_MANAGED_CONTEXT;
  const prevTask = process.env.KONOHA_TASK_ID;
  const prevStrict = process.env.KONOHA_STRICT_BLOCKER;
  try {
    process.env.KONOHA_HOME = path.join(tmp, 'konoha-home');
    delete process.env.KONOHA_MANAGED_CONTEXT;
    delete process.env.KONOHA_TASK_ID;
    delete process.env.KONOHA_STRICT_BLOCKER;

    const src = buildOmpBlockerExtensionSource();
    assert.ok(!src.includes('KONOHA_ACTIVATION_RE'), 'OMP blocker must not use unanchored KONOHA_ACTIVATION_RE');
    assert.ok(!src.includes('rec.systemPrompt'), 'OMP blocker must not read rec.systemPrompt');
    assert.ok(src.includes('konohaIsSlashInvocation(value)'), 'OMP blocker must use konohaIsSlashInvocation');

    const register = loadGeneratedTsExtension(src, tmp, 'omp_ext_1.ts');
    const handlers: Record<string, Array<(e: any) => any>> = {};
    const mockPi = {
      registerCommand: () => {},
      sendUserMessage: () => {},
      on: (name: string, fn: (e: any) => any) => {
        if (!handlers[name]) handlers[name] = [];
        handlers[name].push(fn);
      }
    };
    register(mockPi);

    const fire = (name: string, ev: any) => (handlers[name] || []).map((fn) => fn(ev)).find((r) => r !== undefined);

    // Non-Konoha prompts containing /konoha path or AGENTS.md systemPrompt must NOT activate
    fire('before_agent_start', { systemPrompt: 'Use /konoha when asked', prompt: 'Inspect /home/dev/konoha/src/index.ts' });
    assert.strictEqual(fire('tool_call', { toolName: 'read', input: { path: 'src/a.ts' } }), undefined);
    assert.strictEqual(fire('tool_call', { toolName: 'glob', input: { path: 'src' } }), undefined);

    // Anchored /@genin must activate and block read + glob
    fire('input', { text: '/@genin inspect routing' });
    const readBlocked = fire('tool_call', { toolName: 'read', input: { path: 'src/a.ts' } });
    assert.strictEqual(readBlocked?.block, true, 'read must be blocked after /@genin activation');
    const globBlocked = fire('tool_call', { toolName: 'glob', input: { path: 'src' } });
    assert.strictEqual(globBlocked?.block, true, 'glob must be blocked in OMP after activation');

    // Fresh instance activates on @konoha too
    const register2 = loadGeneratedTsExtension(src, tmp, 'omp_ext_2.ts');
    const handlers2: Record<string, Array<(e: any) => any>> = {};
    register2({
      registerCommand: () => {},
      sendUserMessage: () => {},
      on: (name: string, fn: (e: any) => any) => {
        if (!handlers2[name]) handlers2[name] = [];
        handlers2[name].push(fn);
      }
    });
    const fire2 = (name: string, ev: any) => (handlers2[name] || []).map((fn) => fn(ev)).find((r) => r !== undefined);
    fire2('input', { prompt: '@konoha build widget' });
    assert.strictEqual(fire2('tool_call', { toolName: 'glob', input: { path: 'src' } })?.block, true);
  } finally {
    if (prevHome === undefined) delete process.env.KONOHA_HOME; else process.env.KONOHA_HOME = prevHome;
    if (prevManaged !== undefined) process.env.KONOHA_MANAGED_CONTEXT = prevManaged;
    if (prevTask !== undefined) process.env.KONOHA_TASK_ID = prevTask;
    if (prevStrict !== undefined) process.env.KONOHA_STRICT_BLOCKER = prevStrict;
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
});

test('1b. Pi blocker avoids false activation from systemPrompt/paths and activates on /@anbu', () => {
  const tmp = mkTmp('konoha-pi-blocker-');
  const prevHome = process.env.KONOHA_HOME;
  const prevManaged = process.env.KONOHA_MANAGED_CONTEXT;
  const prevTask = process.env.KONOHA_TASK_ID;
  const prevStrict = process.env.KONOHA_STRICT_BLOCKER;
  try {
    process.env.KONOHA_HOME = path.join(tmp, 'konoha-home');
    delete process.env.KONOHA_MANAGED_CONTEXT;
    delete process.env.KONOHA_TASK_ID;
    delete process.env.KONOHA_STRICT_BLOCKER;

    const src = buildPiBlockerExtensionSource();
    assert.ok(!src.includes('KONOHA_ACTIVATION_RE'), 'Pi blocker must not use unanchored KONOHA_ACTIVATION_RE');
    assert.ok(!src.includes('rec.systemPrompt'), 'Pi blocker must not read rec.systemPrompt');

    const register = loadGeneratedTsExtension(src, tmp, 'pi_ext_1.ts');
    const handlers: Record<string, Array<(e: any) => any>> = {};
    register({
      registerCommand: () => {},
      sendUserMessage: () => {},
      on: (name: string, fn: (e: any) => any) => {
        if (!handlers[name]) handlers[name] = [];
        handlers[name].push(fn);
      }
    });
    const fire = (name: string, ev: any) => (handlers[name] || []).map((fn) => fn(ev)).find((r) => r !== undefined);

    fire('before_agent_start', { systemPrompt: 'AGENTS.md: activate on /konoha', prompt: 'Open /repos/konoha/README.md' });
    assert.strictEqual(fire('tool_call', { toolName: 'read', input: { path: 'src/a.ts' } }), undefined);

    fire('input', { text: '/@anbu fix bug' });
    assert.strictEqual(fire('tool_call', { toolName: 'read', input: { path: 'src/a.ts' } })?.block, true);
  } finally {
    if (prevHome === undefined) delete process.env.KONOHA_HOME; else process.env.KONOHA_HOME = prevHome;
    if (prevManaged !== undefined) process.env.KONOHA_MANAGED_CONTEXT = prevManaged;
    if (prevTask !== undefined) process.env.KONOHA_TASK_ID = prevTask;
    if (prevStrict !== undefined) process.env.KONOHA_STRICT_BLOCKER = prevStrict;
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// OMP & Pi manager agentDir/corrupt JSON/status/spawnCommandSync
// ============================================================================

test('2. Pi manager respects agentDir, aborts on corrupt mcp.json/settings.json, and uses spawnCommandSync', () => {
  const tmp = mkTmp('konoha-pi-mgr-');
  try {
    const agentDir = path.join(tmp, 'custom-pi-agent');
    fs.mkdirSync(agentDir, { recursive: true });

    // Corrupt mcp.json must NOT be overwritten
    const mcpPath = path.join(agentDir, 'mcp.json');
    const corruptMcp = '{ "mcpServers": { "user": true, } // broken json';
    fs.writeFileSync(mcpPath, corruptMcp, 'utf8');

    const regCorrupt = piManager.registerPiMcp(null, null, { agentDir, silent: true });
    assert.strictEqual(regCorrupt.ok, false, 'registerPiMcp must fail on corrupt mcp.json');
    assert.strictEqual(fs.readFileSync(mcpPath, 'utf8'), corruptMcp, 'corrupt mcp.json must stay untouched');

    // Remove corrupt mcp.json, test corrupt settings.json returns early in ensurePiSetup
    fs.unlinkSync(mcpPath);
    const settingsPath = path.join(agentDir, 'settings.json');
    const corruptSettings = '{ broken settings json';
    fs.writeFileSync(settingsPath, corruptSettings, 'utf8');

    const setupCorrupt = piManager.ensurePiSetup({
      agentDir,
      konohaHome: path.join(tmp, 'kh'),
      silent: true,
      force: true,
      skipDetection: true
    });
    assert.strictEqual(setupCorrupt.ok, false, 'ensurePiSetup must return early when adapter fails on corrupt settings.json');
    assert.strictEqual(setupCorrupt.reason, 'pi-settings-corrupt');
    assert.strictEqual(fs.existsSync(mcpPath), false, 'ensurePiSetup must not write mcp.json after adapter failure');

    // Clean setup into custom agentDir (without passing options.home!)
    fs.unlinkSync(settingsPath);
    const setupOk = piManager.ensurePiSetup({
      agentDir,
      konohaHome: path.join(tmp, 'kh'),
      silent: true,
      force: true,
      skipDetection: true
    });
    assert.strictEqual(setupOk.ok, true, 'ensurePiSetup must succeed with agentDir');
    assert.ok(fs.existsSync(path.join(agentDir, 'settings.json')), 'settings.json must be written under agentDir');
    assert.ok(fs.existsSync(path.join(agentDir, 'mcp.json')), 'mcp.json must be written under agentDir');
    assert.ok(fs.existsSync(path.join(agentDir, 'AGENTS.md')), 'AGENTS.md must be written under agentDir');
    assert.ok(fs.existsSync(path.join(agentDir, 'extensions', 'konoha-blocker.ts')), 'blocker extension must be written under agentDir');

    const status = piManager.getPiStatus({ agentDir });
    assert.strictEqual(status.configPath, path.join(agentDir, 'mcp.json'));
    assert.strictEqual(status.mcpKonoha, true);
    assert.strictEqual(status.adapterInstalled, true);
    assert.strictEqual(status.contractDeployed, true);
    assert.strictEqual(status.blockerDeployed, true);

    // Empty isolated home reports unconfigured
    const emptyHome = path.join(tmp, 'empty-home');
    const emptyStatus = piManager.getPiStatus({ home: emptyHome });
    assert.strictEqual(emptyStatus.configPath, path.join(emptyHome, '.pi', 'agent', 'mcp.json'));
    assert.strictEqual(emptyStatus.mcpKonoha, false);
    assert.strictEqual(emptyStatus.adapterInstalled, false);
    assert.strictEqual(emptyStatus.contractDeployed, false);
    assert.strictEqual(emptyStatus.blockerDeployed, false);

    // Verify pi_manager.ts uses spawnCommandSync instead of raw spawnSync
    const piSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'pi_manager.ts'), 'utf8');
    assert.ok(!/\bspawnSync\(/.test(piSrc), 'pi_manager.ts must not call raw spawnSync');
    assert.ok(piSrc.includes('spawnCommandSync(rtkCmd'), 'pi_manager.ts must use spawnCommandSync for rtkCmd');
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
});

test('2b. OMP manager aborts on corrupt mcp.json and respects home/agentDir in getOmpStatus', () => {
  const tmp = mkTmp('konoha-omp-mgr-');
  try {
    const home = path.join(tmp, 'home');
    const agentDir = path.join(home, '.omp', 'agent');
    fs.mkdirSync(agentDir, { recursive: true });

    const mcpPath = path.join(agentDir, 'mcp.json');
    const corruptMcp = '{ "mcpServers": [not-valid-json';
    fs.writeFileSync(mcpPath, corruptMcp, 'utf8');

    const reg = ompManager.registerOmpMcp({ home, silent: true });
    assert.strictEqual(reg.ok, false, 'registerOmpMcp must fail on corrupt mcp.json');
    assert.strictEqual(fs.readFileSync(mcpPath, 'utf8'), corruptMcp, 'corrupt OMP mcp.json must stay untouched');

    fs.unlinkSync(mcpPath);
    const emptyStatus = ompManager.getOmpStatus({ home });
    assert.strictEqual(emptyStatus.mcpKonoha, false);
    assert.strictEqual(emptyStatus.contractDeployed, false);
    assert.strictEqual(emptyStatus.blockerDeployed, false);

    const setup = ompManager.ensureOmpSetup({ home, konohaHome: path.join(tmp, 'kh'), silent: true });
    assert.strictEqual(setup.ok, true);

    const status = ompManager.getOmpStatus({ home });
    assert.strictEqual(status.configPath, mcpPath);
    assert.strictEqual(status.mcpKonoha, true);
    assert.strictEqual(status.contractDeployed, true);
    assert.strictEqual(status.rtkRuleDeployed, true);
    assert.strictEqual(status.blockerDeployed, true);

    const statusByAgentDir = ompManager.getOmpStatus({ agentDir });
    assert.strictEqual(statusByAgentDir.configPath, mcpPath);
    assert.strictEqual(statusByAgentDir.contractDeployed, true);
    assert.strictEqual(statusByAgentDir.blockerDeployed, true);
    const anbuMd = fs.readFileSync(path.join(agentDir, 'agents', 'anbu.md'), 'utf8');
    assert.ok(anbuMd.includes('konoha.use_skills'), 'OMP deployed agent must enforce konoha.use_skills');
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// OpenCode manager strict JSON, read-only tool denies, spawnCommandSync, plugin regex
// ============================================================================

test('3. OpenCode manager preserves corrupt/JSONC config, denies mutating tools on read-only agents, and uses spawnCommandSync', () => {
  const tmp = mkTmp('konoha-oc-mgr-');
  try {
    const home = path.join(tmp, 'home');
    const configPath = path.join(home, '.config', 'opencode', 'opencode.json');
    fs.mkdirSync(path.dirname(configPath), { recursive: true });

    const jsoncContent = '{\n  // user JSONC comment\n  "theme": "tokyonight"\n}\n';
    fs.writeFileSync(configPath, jsoncContent, 'utf8');

    const regRes = opencodeManager.registerOpenCodeMcp('node', path.join(REPO_ROOT, 'dist', 'src', 'file_tools_mcp.js'), true, { home });
    assert.strictEqual(regRes.ok, false, 'registerOpenCodeMcp must fail on malformed/JSONC opencode.json');
    assert.strictEqual(regRes.reason, 'invalid-config');
    assert.strictEqual(fs.readFileSync(configPath, 'utf8'), jsoncContent, 'corrupt/JSONC opencode.json must not be wiped');

    opencodeManager.removeOpenCodeConfig(true, { home });
    assert.strictEqual(fs.readFileSync(configPath, 'utf8'), jsoncContent, 'removeOpenCodeConfig must not wipe corrupt/JSONC opencode.json');

    // Valid config: check read-only agent tool denies in opencode.json and generated .md
    fs.writeFileSync(configPath, JSON.stringify({ mcp: {} }, null, 2), 'utf8');
    const okRes = opencodeManager.registerOpenCodeMcp('node', path.join(REPO_ROOT, 'dist', 'src', 'file_tools_mcp.js'), true, { home });
    assert.strictEqual(okRes.ok, true);
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));

    for (const roName of ['genin', 'chunin', 'advisor']) {
      const roAgent = cfg.agent?.[roName];
      assert.ok(roAgent, `opencode.json must register @${roName}`);
      assert.ok(roAgent.tools && typeof roAgent.tools === 'object', `@${roName} must have explicit tools denies`);
      for (const blocked of GENIN_BLOCKED_TOOLS) {
        assert.strictEqual(roAgent.tools[`konoha_${blocked}`], false, `@${roName} must deny konoha_${blocked}`);
      }
      assert.strictEqual(roAgent.tools.aislop_fix, false, `@${roName} must deny aislop_fix`);
      assert.strictEqual(roAgent.tools.aislop_baseline, false, `@${roName} must deny aislop_baseline`);
      assert.strictEqual(roAgent.tools.aislop_aislop_fix, false, `@${roName} must deny aislop_aislop_fix`);
      assert.strictEqual(roAgent.tools.aislop_aislop_baseline, false, `@${roName} must deny aislop_aislop_baseline`);

      const md = opencodeManager.generateOpenCodeSubagentMd({ name: roName, instructions: 'Inspect only' });
      assert.ok(md.includes('tools:\n'), `generateOpenCodeSubagentMd(${roName}) must emit tools frontmatter`);
      assert.ok(md.includes('  konoha_code_remove: false\n'), `${roName}.md must deny konoha_code_remove`);
      assert.ok(md.includes('  aislop_fix: false\n'), `${roName}.md must deny aislop_fix`);
      assert.ok(md.includes('  aislop_baseline: false\n'), `${roName}.md must deny aislop_baseline`);
    }

    // Writable agent must not have read-only tool denies
    assert.strictEqual(cfg.agent?.anbu?.tools, undefined, '@anbu must not have read-only tool denies');
    const anbuMd = opencodeManager.generateOpenCodeSubagentMd({ name: 'anbu', instructions: 'Fix bugs' });
    assert.ok(!anbuMd.includes('konoha_code_remove: false'), '@anbu.md must not deny konoha_code_remove');

    // Verify opencode_manager.ts uses spawnCommandSync instead of raw spawnSync
    const ocSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'opencode_manager.ts'), 'utf8');
    assert.ok(!/\bspawnSync\(/.test(ocSrc), 'opencode_manager.ts must not call raw spawnSync');
    assert.ok(ocSrc.includes('spawnCommandSync(rtkCmd'), 'opencode_manager.ts must use spawnCommandSync');
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
});

test('3b. OpenCode plugin command.execute.before matches /@ninja, @konoha, advisor forms', async () => {
  const tmp = mkTmp('konoha-oc-plugin-');
  const prevHome = process.env.KONOHA_HOME;
  try {
    process.env.KONOHA_HOME = path.join(tmp, 'kh');
    const pluginSrc = buildOpenCodePluginSource();
    const pluginPath = path.join(tmp, 'konoha_plugin.ts');
    fs.writeFileSync(pluginPath, pluginSrc, 'utf8');
    delete require.cache[require.resolve(pluginPath)];
    const plugin = require(pluginPath).default;
    const hooks = await plugin.server({ directory: tmp });

    const matchedCommands = ['konoha', '/konoha', '@konoha', '/@konoha', '/@genin', '@anbu', 'advisor', '/@advisor', 'tokubetsu_jonin', 'tokubetsu-jonin'];
    for (let i = 0; i < matchedCommands.length; i++) {
      const sid = `sess-match-${i}`;
      await hooks['command.execute.before']({ command: matchedCommands[i], sessionID: sid });
      await assert.rejects(
        () => hooks['tool.execute.before']({ tool: 'read', sessionID: sid }, { args: { path: path.join(tmp, 'x.ts') } }),
        /FORBIDDEN/,
        `Command "${matchedCommands[i]}" must activate enforcement`
      );
    }

    // Unrelated command must NOT activate
    const otherSid = 'sess-other';
    await hooks['command.execute.before']({ command: 'help', sessionID: otherSid });
    await hooks['tool.execute.before']({ tool: 'read', sessionID: otherSid }, { args: { path: path.join(tmp, 'x.ts') } });
  } finally {
    if (prevHome === undefined) delete process.env.KONOHA_HOME; else process.env.KONOHA_HOME = prevHome;
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// Codex TOML parser, filter, remove & escaping
// ============================================================================

test('4. Codex TOML parser stops subtable bleed, handles quoted headers, multiline args, literal/basic strings, and escaping', () => {
  const toml = [
    '[mcp_servers."konoha"] # trailing comment',
    'command = "C:\\\\Program Files\\\\nodejs\\\\node.exe" # inline comment',
    'args = [',
    '  "C:\\\\Users\\\\Alice\'s PC\\\\launcher.js", # apostrophe + win path',
    "  'C:\\raw\\literal\\arg.js',",
    '  "--spec=semble[mcp]@latest",',
    ']',
    '',
    '[mcp_servers.konoha.env]',
    'command = "ENV_BLEED_MUST_BE_IGNORED"',
    'args = ["ENV_BLEED"]',
    '',
    '[ mcp_servers . \'custom_srv\' ]',
    "command = 'C:\\bin\\tool.exe'",
    'args = ["--ok"]',
    ''
  ].join('\n');

  const parsed = codexManager.parseCodexToml(toml);
  assert.strictEqual(parsed.mcp_servers.konoha.command, 'C:\\Program Files\\nodejs\\node.exe');
  assert.deepStrictEqual(parsed.mcp_servers.konoha.args, [
    "C:\\Users\\Alice's PC\\launcher.js",
    'C:\\raw\\literal\\arg.js',
    '--spec=semble[mcp]@latest'
  ]);
  assert.strictEqual(parsed.mcp_servers.custom_srv.command, 'C:\\bin\\tool.exe');
  assert.deepStrictEqual(parsed.mcp_servers.custom_srv.args, ['--ok']);

  // Multiline strings & arrays with '[' lines must not corrupt TOML; quoted/spaced managed tables must not duplicate
  const existingUserToml = [
    '[agents.my_notes]',
    'prompt = """',
    '[mcp_servers.konoha]',
    '[agents.genin]',
    '"""',
    "literal_prompt = '''",
    '[features]',
    "'''",
    'matrix = [',
    '  ["a", "b"],',
    ']',
    '',
    '[ mcp_servers . "konoha" ]',
    'command = "old-konoha"',
    '',
    '[agents."genin"]',
    'description = "stale genin"',
    ''
  ].join('\n');

  const updated = codexManager.updateCodexTomlMcp(existingUserToml, 'node', '/srv/launcher.js');
  assert.ok(updated.includes('prompt = """\n[mcp_servers.konoha]\n[agents.genin]\n"""'), 'multiline basic string with [ headers must stay intact');
  assert.ok(updated.includes("literal_prompt = '''\n[features]\n'''"), 'multiline literal string with [ headers must stay intact');
  assert.ok(updated.includes('matrix = [\n  ["a", "b"],\n]'), 'multiline nested array must stay intact');
  assert.ok(!updated.includes('old-konoha'), 'quoted/spaced [ mcp_servers . "konoha" ] must be stripped before re-emitting');
  assert.ok(!updated.includes('stale genin'), 'quoted [agents."genin"] must be stripped before re-emitting');

  // removeCodexConfig respects multiline strings and quoted headers
  const tmp = mkTmp('konoha-codex-rm-');
  try {
    const cfgPath = path.join(tmp, 'config.toml');
    fs.writeFileSync(cfgPath, existingUserToml, 'utf8');
    codexManager.removeCodexConfig(true, { configPath: cfgPath, konohaHome: path.join(tmp, 'kh') });
    const afterRemove = fs.readFileSync(cfgPath, 'utf8');
    assert.ok(afterRemove.includes('prompt = """\n[mcp_servers.konoha]\n[agents.genin]\n"""'), 'removeCodexConfig must preserve multiline strings containing [');
    assert.ok(!afterRemove.includes('old-konoha'), 'removeCodexConfig must remove quoted/spaced konoha server');
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }

  // Escaping in codex_manager_helpers and codex_manager
  assert.strictEqual(
    codexHelpers._escapeTomlBasicMultiline('C:\\Users\\dev and """triple"""'),
    'C:\\\\Users\\\\dev and \\"\\"\\"triple\\"\\"\\"'
  );
  const subToml = codexHelpers.generateCodexSubagentToml({
    name: 'anbu',
    instructions: 'Path C:\\repo\\file and """quote"""'
  });
  assert.ok(subToml.includes('C:\\\\repo\\\\file'), 'subagent TOML must escape backslashes in developer_instructions');

  const codexSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'codex_manager.ts'), 'utf8');
  assert.ok(
    codexSrc.includes("getRoleDescription(a).replace(/\\\\/g, '\\\\\\\\').replace(/\"/g, '\\\\\"').replace(/\\r?\\n/g, ' ')"),
    'codex_manager._buildCodexAgentBlocks must escape backslashes and CRLF'
  );
});

// ============================================================================
// Client identity & session detection
// ============================================================================

test('5. client_identity prevents false OMP classification and resolves OMP session IDs', () => {
  // False OMP classification guard
  assert.strictEqual(kernel.mapClientName('prompt-cli'), 'prompt-cli');
  assert.strictEqual(kernel.mapClientName('composer'), 'composer');
  assert.strictEqual(kernel.mapClientName('computer-use'), 'computer-use');

  // Valid OMP identities
  assert.strictEqual(kernel.mapClientName('omp'), 'omp');
  assert.strictEqual(kernel.mapClientName('omp-cli'), 'omp');
  assert.strictEqual(kernel.mapClientName('my_omp'), 'omp');
  assert.strictEqual(kernel.mapClientName('oh-my-pi'), 'omp');
  assert.strictEqual(kernel.mapClientName('@oh-my-pi/pi-coding-agent'), 'omp');

  // OpenCode hyphenated alias
  assert.strictEqual(kernel.mapClientName('open-code'), 'opencode');

  // OMP session ID resolution precedence & .omp-scoped PI_SESSION_FILE fallback
  assert.strictEqual(kernel.resolveSessionIdForClientEnv('omp', { OMP_SESSION_ID: 'id-1', OMP_SESSION: 'id-2' }), 'id-1');
  assert.strictEqual(kernel.resolveSessionIdForClientEnv('omp', { OMP_SESSION: 'id-2', OMP_AGENT_ID: 'id-3' }), 'id-2');
  assert.strictEqual(kernel.resolveSessionIdForClientEnv('omp', { OMP_AGENT_ID: 'id-3' }), 'id-3');
  assert.strictEqual(
    kernel.resolveSessionIdForClientEnv('omp', { OMP_SESSION_FILE: '/home/u/.omp/sessions/omp-sess-7.jsonl' }),
    'omp-sess-7'
  );
  assert.strictEqual(
    kernel.resolveSessionIdForClientEnv('omp', { PI_SESSION_FILE: '/home/u/.omp/agent/sessions/omp-from-pi-8.jsonl' }),
    'omp-from-pi-8'
  );
  assert.strictEqual(
    kernel.resolveSessionIdForClientEnv('omp', { PI_SESSION_FILE: '/home/u/.pi/agent/sessions/pi-only-9.jsonl' }),
    '',
    'non-.omp PI_SESSION_FILE must not leak into OMP session ID'
  );
});

test('5b. client_detection resolves .claude session IDs, inspects multiple direct .jsonl files, and orders DB lookup by last_active_at DESC', () => {
  const tmp = mkTmp('konoha-client-det-');
  const prevClaudeDir = process.env.CLAUDE_CONFIG_DIR;
  const prevActive = kernel.getActiveClient();
  const prevWs = kernel.getWorkspaceRoot();
  const prevOverride = kernel.getSessionAgentOverride();
  try {
    const fakeWs = path.join(tmp, 'my-proj');
    fs.mkdirSync(fakeWs, { recursive: true });
    const claudeCfg = path.join(tmp, '.claude');
    const slug = fakeWs.replace(/[^a-zA-Z0-9-]/g, '-');
    const projDir = path.join(claudeCfg, 'projects', slug);
    fs.mkdirSync(projDir, { recursive: true });

    // Older transcript has agent marker; newer transcript in SAME dir has no agent marker
    const olderFile = path.join(projDir, 'claude-sess-older.jsonl');
    const newerFile = path.join(projDir, 'claude-sess-newer.jsonl');
    fs.writeFileSync(olderFile, JSON.stringify({ content: '[anbu] active' }) + '\n', 'utf8');
    fs.writeFileSync(newerFile, JSON.stringify({ content: 'ordinary user message' }) + '\n', 'utf8');
    const nowSec = Date.now() / 1000;
    fs.utimesSync(olderFile, nowSec - 60, nowSec - 60);
    fs.utimesSync(newerFile, nowSec, nowSec);

    process.env.CLAUDE_CONFIG_DIR = claudeCfg;
    kernel.setWorkspaceRoot(fakeWs);
    kernel.setActiveClient('claudecode');
    kernel.setSessionAgentOverride(null);

    const clientDetection = require('../dist/src/client_detection');
    const detected = clientDetection.detectActiveAgent();
    assert.strictEqual(detected, 'anbu', 'detectActiveAgent must inspect multiple direct .jsonl transcripts in same .claude dir');

    // Verify session ID was saved via .claude path resolution
    const savedSess = clientDetection.getActiveSessionId(fakeWs, 'claudecode');
    assert.strictEqual(savedSess, 'claude-sess-older', 'resolveSessionIdForPath must match .claude path segment');

    // Verify _detectFromSessionDb SQL includes ORDER BY last_active_at DESC LIMIT 1
    const detSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'client_detection.ts'), 'utf8');
    assert.match(detSrc, /SELECT session_id, transcript_path FROM active_sessions[\s\S]*ORDER BY last_active_at DESC LIMIT 1/);
  } finally {
    if (prevClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevClaudeDir;
    kernel.setActiveClient(prevActive);
    kernel.setWorkspaceRoot(prevWs);
    kernel.setSessionAgentOverride(prevOverride);
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// Project-only guardrail
// ============================================================================

test('6. Project guardrail blocks symlink bypass, handles quote-aware/Windows RTK, allows root PLAN.md & task plan.md, ignores pattern key, delegates aliases, and supports .ts fallback', () => {
  const tmp = mkTmp('konoha-guard-b2-');
  try {
    // 6a. Harness alias delegation via mapClientName
    assert.strictEqual(guardrail.normalizeHarness('oh-my-pi'), 'omp');
    assert.strictEqual(guardrail.normalizeHarness('antigravity-cli'), 'antigravity');
    assert.strictEqual(guardrail.normalizeHarness('antigravity-ide'), 'antigravity');
    assert.strictEqual(guardrail.normalizeHarness('open-code'), 'opencode');
    assert.strictEqual(guardrail.normalizeHarness('prompt-cli'), 'prompt-cli');

    // 6b. Symlink bypass prevention (simulating macOS /tmp -> /private/tmp)
    const symlinkToRepo = path.join(tmp, 'repo-link');
    fs.symlinkSync(REPO_ROOT, symlinkToRepo, process.platform === 'win32' ? 'junction' : 'dir');
    const viaSymlinkExisting = guardrail.evaluateProjectMcpGuardrail(
      { cwd: REPO_ROOT, tool_name: 'Read', tool_input: { file_path: path.join(symlinkToRepo, 'package.json') } },
      { harness: 'claudecode' }
    );
    assert.strictEqual(viaSymlinkExisting.allowed, false, 'Read via symlink to Konoha repo must be denied');
    assert.strictEqual(viaSymlinkExisting.code, 'KONOHA_MCP_REQUIRED_READ');

    const viaSymlinkMissing = guardrail.evaluateProjectMcpGuardrail(
      { cwd: REPO_ROOT, tool_name: 'Read', tool_input: { file_path: path.join(symlinkToRepo, 'src', 'nonexistent_future_file.ts') } },
      { harness: 'claudecode' }
    );
    assert.strictEqual(viaSymlinkMissing.allowed, false, 'Read of non-existent file via symlink to Konoha repo must be denied');

    // 6c. Quote-aware & Windows RTK command parsing
    const allowedCmds = [
      'rtk node --test --test-name-pattern="a;b && c || d" tests/test_omp_manager.ts',
      'FOO="x;y && z" rtk git status',
      'C:\\bin\\rtk.exe git status',
      '"C:\\Program Files\\rtk\\rtk.cmd" git diff',
      'C:\\tools\\rtk.bat test',
      'C:\\nodejs\\NODE.EXE scripts\\rtk_exec.js git status'
    ];
    for (const command of allowedCmds) {
      const ev = guardrail.evaluateProjectMcpGuardrail(
        { cwd: REPO_ROOT, tool_name: 'Bash', tool_input: { command } },
        { harness: 'claudecode' }
      );
      assert.strictEqual(ev.allowed, true, `Expected RTK allow for: ${command} (got ${ev.code}: ${ev.reason})`);
    }

    const deniedCmd = guardrail.evaluateProjectMcpGuardrail(
      { cwd: REPO_ROOT, tool_name: 'Bash', tool_input: { command: 'rtk git status && node script.js' } },
      { harness: 'claudecode' }
    );
    assert.strictEqual(deniedCmd.allowed, false);
    assert.strictEqual(deniedCmd.code, 'RTK_REQUIRED');

    // 6d. Root PLAN.md (Rule 3) and trusted task plan.md allowed; other plan.md denied
    const rootPlanEv = guardrail.evaluateProjectMcpGuardrail(
      { cwd: REPO_ROOT, tool_name: 'Write', tool_input: { file_path: path.join(REPO_ROOT, 'PLAN.md') } },
      { harness: 'claudecode' }
    );
    assert.strictEqual(rootPlanEv.allowed, true, 'Rule 3 root <repoRoot>/PLAN.md must be allowed');

    const trustedTaskPlan = path.join(tmp, '.konoha', 'tmp', 'claudecode', 'proj123', 'sess456', 'scratch', 'tasks', 't1', 'plan.md');
    const taskPlanEv = guardrail.evaluateProjectMcpGuardrail(
      { cwd: REPO_ROOT, tool_name: 'Write', tool_input: { file_path: trustedTaskPlan } },
      { harness: 'claudecode' }
    );
    assert.strictEqual(taskPlanEv.allowed, true, 'Trusted task plan.md must be allowed');

    const nestedPlanEv = guardrail.evaluateProjectMcpGuardrail(
      { cwd: REPO_ROOT, tool_name: 'Write', tool_input: { file_path: path.join(REPO_ROOT, 'src', 'PLAN.md') } },
      { harness: 'claudecode' }
    );
    assert.strictEqual(nestedPlanEv.allowed, false, 'Non-root src/PLAN.md must stay denied');
    assert.strictEqual(nestedPlanEv.code, 'RETIRED_LEGACY_IPC');

    const lowerRootPlanEv = guardrail.evaluateProjectMcpGuardrail(
      { cwd: REPO_ROOT, tool_name: 'Write', tool_input: { file_path: path.join(REPO_ROOT, 'plan.md') } },
      { harness: 'claudecode' }
    );
    assert.strictEqual(lowerRootPlanEv.allowed, false, 'Lowercase <repoRoot>/plan.md must stay denied');
    assert.strictEqual(lowerRootPlanEv.code, 'RETIRED_LEGACY_IPC');

    // 6e. 'pattern' removed from TARGET_PATH_KEYS
    const scope = guardrail.resolveKonohaProjectScope(
      { cwd: tmp, tool_name: 'Grep', tool_input: { pattern: 'runSannin', path: path.join(REPO_ROOT, 'src') } }
    );
    assert.strictEqual(scope.inKonohaRepo, true, 'Grep must extract path instead of pattern');
    assert.strictEqual(scope.targetPath, path.join(REPO_ROOT, 'src'));

    // 6f. .ts fallback in guardrail_plugin_templates.ts & scripts/konoha_project_mcp_guard.ts (without dist/)
    assert.ok(
      kernel.PLUGIN_GUARD_BRIDGE_TS.includes("path.join(repoRoot, 'src', 'project_konoha_mcp_guardrail.ts')"),
      'PLUGIN_GUARD_BRIDGE_TS must include .ts fallback extension'
    );

    const noDistFixture = path.join(tmp, 'no-dist-repo');
    fs.mkdirSync(path.join(noDistFixture, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(noDistFixture, 'src'), { recursive: true });
    fs.writeFileSync(path.join(noDistFixture, 'package.json'), JSON.stringify({ name: 'konoha-mcp', version: '2.2.29' }));
    fs.symlinkSync(path.join(REPO_ROOT, 'bin'), path.join(noDistFixture, 'bin'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(
      path.join(noDistFixture, 'src', 'project_konoha_mcp_guardrail.ts'),
      `const realMod: Record<string, unknown> = require(${JSON.stringify(path.join(REPO_ROOT, 'dist', 'src', 'project_konoha_mcp_guardrail.js'))});\nmodule.exports = realMod;\n`,
      'utf8'
    );
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'konoha_project_mcp_guard.ts'),
      path.join(noDistFixture, 'scripts', 'konoha_project_mcp_guard.ts')
    );

    const cliOut = execFileSync(
      process.execPath,
      [path.join(noDistFixture, 'scripts', 'konoha_project_mcp_guard.ts'), '--harness', 'oh-my-pi', '--cwd', REPO_ROOT],
      {
        cwd: noDistFixture,
        input: JSON.stringify({ cwd: REPO_ROOT, tool_name: 'Read', tool_input: { file_path: path.join(REPO_ROOT, 'package.json') } }),
        encoding: 'utf8'
      }
    );
    const parsedOut = JSON.parse(cliOut.trim());
    assert.strictEqual(parsedOut.decision, 'deny', 'guard CLI must resolve src/*.ts fallback when dist/ is absent');
    assert.strictEqual(parsedOut.block, true, 'oh-my-pi harness must normalize to omp and emit block: true');
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true });
  }
});
