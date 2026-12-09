#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SANDBOX_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-zero-proj-'));
const SANDBOX_HOME = path.join(SANDBOX_ROOT, 'home');
const SANDBOX_KONOHA_HOME = path.join(SANDBOX_HOME, '.konoha');
const PROJECT_DIR = path.join(SANDBOX_ROOT, 'user-project');

fs.mkdirSync(SANDBOX_HOME, { recursive: true });
fs.mkdirSync(SANDBOX_KONOHA_HOME, { recursive: true });
fs.mkdirSync(path.join(PROJECT_DIR, 'src'), { recursive: true });

const PREV_ENV = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  KONOHA_HOME: process.env.KONOHA_HOME,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  ACTIVE_CLIENT: process.env.ACTIVE_CLIENT,
  KONOHA_CLIENT: process.env.KONOHA_CLIENT
};

process.env.HOME = SANDBOX_HOME;
process.env.USERPROFILE = SANDBOX_HOME;
process.env.KONOHA_HOME = SANDBOX_KONOHA_HOME;
process.env.XDG_CONFIG_HOME = path.join(SANDBOX_HOME, '.config');

const agentManager = require('../dist/src/agent_manager');
const antigravityManager = require('../dist/src/antigravity_manager');
const antigravityAgents = require('../dist/src/antigravity_agents');
const cursorManager = require('../dist/src/cursor_manager');
const claudeCode = require('../dist/src/mcp_clients/claude_code');
const commandCode = require('../dist/src/mcp_clients/command_code');
const opencodeManager = require('../dist/src/opencode_manager');
const codexManager = require('../dist/src/codex_manager');
const piManager = require('../dist/src/pi_manager');
const ompManager = require('../dist/src/omp_manager');
const deployer = require('../dist/src/agent_deployer');
const { deployKonohaCommands } = require('../dist/src/client_commands');
const { ensureProjectKonohaGuardPlugin } = require('../dist/src/project_konoha_mcp_guardrail');
const { installClient } = require('../scripts/install-client.ts');
const { detectAllClientFlags } = require('../dist/bin/commands/init');
const { setupClientIntegrations } = require('../dist/bin/commands/init_clients');
const {
  resolveClientAislopConfig,
  getClientAislopPaths
} = require('@konoha/kernel');
const { executeAislopScan, runAntiSlopAudit } = require('../dist/src/mcp/anti_slop');

const FORBIDDEN_PROJECT_ENTRIES = [
  '.aislop',
  '.aislopignore',
  '.dockerignore',
  '.opencode',
  '.cursor',
  '.claude',
  '.mcp.json',
  '.gemini',
  '.commandcode',
  '.codex',
  '.pi',
  '.omp',
  '.agents',
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  'opencode.json'
];

function git(args, cwd = PROJECT_DIR) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return (res.stdout || '').trim();
}

function snapshotTree(rootDir) {
  const map = {};
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(rootDir, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        map[rel + '/'] = 'dir';
        walk(full);
      } else {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        map[rel] = `file:${hash}`;
      }
    }
  }
  walk(rootDir);
  return map;
}

function assertZeroProjectPollution(expectedSnapshot, contextLabel) {
  const current = snapshotTree(PROJECT_DIR);
  assert.deepStrictEqual(
    current,
    expectedSnapshot,
    `${contextLabel}: project workspace tree must have 0 created, modified, or deleted files`
  );
  for (const name of FORBIDDEN_PROJECT_ENTRIES) {
    assert.strictEqual(
      fs.existsSync(path.join(PROJECT_DIR, name)),
      false,
      `${contextLabel}: forbidden workspace entry ${name} must not exist`
    );
  }
  assert.strictEqual(
    git(['status', '--porcelain', '--ignored']),
    '',
    `${contextLabel}: git status must remain completely clean`
  );
}

function restoreEnv() {
  for (const [k, v] of Object.entries(PREV_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

async function run() {
  console.log('\n--- Testing Zero Project Injection & Global Per-Harness Aislop Config ---');

  try {
    fs.writeFileSync(
      path.join(PROJECT_DIR, 'package.json'),
      JSON.stringify({ name: 'clean-user-app', version: '1.0.0', private: true }, null, 2) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(PROJECT_DIR, 'src', 'clean.js'),
      "'use strict';\n\nfunction add(a, b) {\n  return a + b;\n}\n\nmodule.exports = { add };\n",
      'utf8'
    );
    fs.writeFileSync(path.join(PROJECT_DIR, 'README.md'), '# Clean App\n', 'utf8');

    git(['init', '-q']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Tester']);
    git(['add', 'package.json', 'src/clean.js', 'README.md']);
    git(['commit', '-q', '-m', 'initial clean commit']);

    const baselineSnapshot = snapshotTree(PROJECT_DIR);

    // CLI --project flag remains strictly global-only
    const flags = detectAllClientFlags(['--client=all', '--project']);
    assert.strictEqual(flags.deployProject, false, '--project flag must not enable project injection');
    assert.strictEqual(flags.appendProject, false, '--project flag must not enable project appending');

    const guardRes = ensureProjectKonohaGuardPlugin(PROJECT_DIR);
    assert.strictEqual(guardRes.skipped, true, 'Non-Konoha project must never receive .agents guard plugin');

    // Execute all 8 harness installers + command deployer + install-client + init_clients
    const agents = agentManager.loadAgents();
    const commonOpts = {
      home: SANDBOX_HOME,
      konohaHome: SANDBOX_KONOHA_HOME,
      projectRoot: PROJECT_DIR,
      deployProject: true,
      appendProject: true,
      force: true,
      skipDetection: true,
      silent: true,
      agents
    };

    antigravityManager.ensureAntigravitySetup(commonOpts);
    antigravityManager.ensureAntigravityMcpSchemas({ home: SANDBOX_HOME });
    const agyAgentsRes = antigravityAgents.ensureAntigravityAgents(agents, { home: SANDBOX_HOME, projectDir: PROJECT_DIR });
    assert.strictEqual(agyAgentsRes.project, null, 'Antigravity agents must not deploy into projectDir');

    cursorManager.ensureCursorSetup(commonOpts);
    assert.strictEqual(cursorManager.registerCursorProjectMcp('python3', null, true, { projectRoot: PROJECT_DIR }), false);
    assert.strictEqual(cursorManager.deployProjectCursor(PROJECT_DIR, agents, true), false);

    claudeCode.ensureClaudeCodeSetup({ ...commonOpts, ruleContent: agentManager.generateClaudeCodeMd(agents) });
    assert.strictEqual(claudeCode.deployProjectClaudeMd(PROJECT_DIR, '# test', true), false);

    opencodeManager.ensureOpenCodeSetup(commonOpts);
    commandCode.ensureCommandCodeSetup(commonOpts);
    codexManager.ensureCodexSetup(commonOpts);
    piManager.ensurePiSetup(commonOpts);
    ompManager.ensureOmpSetup({ ...commonOpts, nodeCmd: process.execPath });
    ompManager.deployOmpAgents(commonOpts);

    await installClient('all', { home: SANDBOX_HOME, projectRoot: PROJECT_DIR, deployProject: true, appendProject: true, silent: true });

    deployer.deployGlobalClientConfigs({
      pythonCmd: 'python3',
      serverPath: path.join(__dirname, '..', 'dist', 'src', 'server.js'),
      agents,
      home: SANDBOX_HOME,
      projectRoot: PROJECT_DIR,
      deployProject: true,
      force: true
    });

    const cmdRes = deployKonohaCommands({ home: SANDBOX_HOME, projectRoot: PROJECT_DIR, force: true });
    assert.strictEqual(cmdRes.deployed.some((d) => d.scope === 'project'), false, 'Slash commands must never deploy in project scope');

    const origLog = console.log;
    console.log = () => {};
    try {
      setupClientIntegrations({
        home: SANDBOX_HOME,
        currentCwd: PROJECT_DIR,
        deployProject: true,
        appendProject: true,
        force: true,
        allowCursor: true,
        allowClaudeCode: true,
        allowOpencode: true,
        allowCommandCode: true,
        allowCodex: true,
        allowPi: true,
        allowOmp: true,
        allowAntigravity: true
      });
    } finally {
      console.log = origLog;
    }

    assertZeroProjectPollution(baselineSnapshot, 'All 8 client harnesses + installers');

    // Assert all 8 global harness dirs received MCP configs + global aislop config.yml & .aislopignore
    const expectedClients = ['antigravity', 'cursor', 'claudecode', 'opencode', 'commandcode', 'codex', 'pi', 'omp'];
    for (const c of expectedClients) {
      const paths = getClientAislopPaths(c, { home: SANDBOX_HOME, konohaHome: SANDBOX_KONOHA_HOME });
      assert.ok(fs.existsSync(paths.configPath), `${c} global aislop config.yml must exist at ${paths.configPath}`);
      assert.ok(fs.existsSync(paths.ignorePath), `${c} global .aislopignore must exist at ${paths.ignorePath}`);
      const resolved = resolveClientAislopConfig({ client: c, home: SANDBOX_HOME, konohaHome: SANDBOX_KONOHA_HOME });
      assert.strictEqual(resolved.client, c, `${c} resolveClientAislopConfig must match harness`);
      assert.strictEqual(resolved.source, 'client', `${c} config must load from client harness global dir`);
      assert.strictEqual(resolved.configPath, paths.configPath);
      assert.strictEqual(resolved.config.quality.maxFunctionLoc, 80, `${c} global config must enforce 80-line function ceiling`);
      assert.strictEqual(resolved.config.quality.maxFileLoc, 450, `${c} global config must enforce 450-line file ceiling`);
      assert.strictEqual(resolved.config.quality.maxNesting, 3, `${c} global config must enforce maxNesting=3`);
      assert.strictEqual(resolved.config.quality.maxParams, 4, `${c} global config must enforce maxParams=4`);
      assert.strictEqual(resolved.config.security.audit, true, `${c} global config must enable security.audit`);
      assert.strictEqual(resolved.config.security.auditTimeout, 25000, `${c} global config must pin auditTimeout=25000`);
    }

    // Konoha itself stays on 800/150/3/5 via project overlay while user templates and
    // per-client global configs enforce the stricter 450/80/3/4 profile + security audit.
    const repoRoot = path.join(__dirname, '..');
    const projectAislop = fs.readFileSync(path.join(repoRoot, '.aislop', 'config.yml'), 'utf8');
    assert.match(projectAislop, /\bmaxFileLoc:\s*800\b/, '.aislop/config.yml must set the Konoha project cap maxFileLoc: 800');
    assert.match(projectAislop, /\bmaxFunctionLoc:\s*150\b/, '.aislop/config.yml must set the Konoha project function cap maxFunctionLoc: 150');
    assert.match(projectAislop, /\bmaxNesting:\s*3\b/, '.aislop/config.yml must keep maxNesting: 3');
    assert.match(projectAislop, /\bmaxParams:\s*5\b/, '.aislop/config.yml must keep maxParams: 5');
    const konohaOverlay = resolveClientAislopConfig({
      client: 'cursor',
      home: SANDBOX_HOME,
      konohaHome: SANDBOX_KONOHA_HOME,
      projectPath: repoRoot
    });
    assert.strictEqual(konohaOverlay.config.quality.maxFileLoc, 800, 'Konoha repo overlay must preserve maxFileLoc=800');
    assert.strictEqual(konohaOverlay.config.quality.maxFunctionLoc, 150, 'Konoha repo overlay must preserve maxFunctionLoc=150');
    assert.strictEqual(konohaOverlay.config.quality.maxParams, 5, 'Konoha repo overlay must preserve maxParams=5');
    for (const templateRel of ['src/templates/.aislop/config.yml']) {
      const yamlText = fs.readFileSync(path.join(repoRoot, templateRel), 'utf8');
      const declared = Number((yamlText.match(/\bmaxFileLoc:\s*(\d+)/) || [])[1]);
      const declaredFn = Number((yamlText.match(/\bmaxFunctionLoc:\s*(\d+)/) || [])[1]);
      const declaredNest = Number((yamlText.match(/\bmaxNesting:\s*(\d+)/) || [])[1]);
      const declaredParams = Number((yamlText.match(/\bmaxParams:\s*(\d+)/) || [])[1]);
      assert.strictEqual(declared, 450, `${templateRel} must pin the generated-project maxFileLoc: 450`);
      assert.strictEqual(declaredFn, 80, `${templateRel} must pin the generated-project maxFunctionLoc: 80`);
      assert.strictEqual(declaredNest, 3, `${templateRel} must pin maxNesting: 3`);
      assert.strictEqual(declaredParams, 4, `${templateRel} must pin maxParams: 4`);
      assert.match(yamlText, /\baudit:\s*true\b/, `${templateRel} must enable security.audit`);
      assert.match(yamlText, /\bauditTimeout:\s*25000\b/, `${templateRel} must pin security.auditTimeout: 25000`);
    }

    const cursorMcp = JSON.parse(fs.readFileSync(path.join(SANDBOX_HOME, '.cursor', 'mcp.json'), 'utf8'));
    assert.strictEqual(cursorMcp.mcpServers.aislop.env.AISLOP_NO_HISTORY, '1');
    assert.strictEqual(cursorMcp.mcpServers.aislop.env.AISLOP_CONFIG_PATH, path.join(SANDBOX_HOME, '.cursor', 'aislop', 'config.yml'));

    const claudeMcp = JSON.parse(fs.readFileSync(path.join(SANDBOX_HOME, '.claude.json'), 'utf8'));
    assert.strictEqual(claudeMcp.mcpServers.aislop.env.AISLOP_NO_HISTORY, '1');
    assert.strictEqual(claudeMcp.mcpServers.aislop.env.AISLOP_CONFIG_PATH, path.join(SANDBOX_HOME, '.claude', 'aislop', 'config.yml'));

    const opencodeCfg = JSON.parse(fs.readFileSync(path.join(SANDBOX_HOME, '.config', 'opencode', 'opencode.json'), 'utf8'));
    assert.strictEqual(opencodeCfg.mcp.aislop.environment.AISLOP_NO_HISTORY, '1');
    assert.strictEqual(opencodeCfg.mcp.aislop.environment.AISLOP_CONFIG_PATH, path.join(SANDBOX_HOME, '.config', 'opencode', 'aislop', 'config.yml'));

    const codexToml = fs.readFileSync(path.join(SANDBOX_HOME, '.codex', 'config.toml'), 'utf8');
    assert.ok(codexToml.includes('[mcp_servers.aislop.env]'), 'Codex TOML must configure [mcp_servers.aislop.env]');
    assert.ok(codexToml.includes('AISLOP_NO_HISTORY = "1"'), 'Codex aislop env must disable project history');
    assert.ok(
      codexToml.includes(`AISLOP_CONFIG_PATH = "${path.join(SANDBOX_HOME, '.codex', 'aislop', 'config.yml').replace(/\\/g, '\\\\')}"`),
      'Codex aislop env must point AISLOP_CONFIG_PATH to global Codex dir'
    );

    const ccMcp = JSON.parse(fs.readFileSync(path.join(SANDBOX_HOME, '.commandcode', 'mcp.json'), 'utf8'));
    assert.strictEqual(ccMcp.mcpServers.aislop.env.AISLOP_NO_HISTORY, '1');
    assert.strictEqual(ccMcp.mcpServers.aislop.env.AISLOP_CONFIG_PATH, path.join(SANDBOX_HOME, '.commandcode', 'aislop', 'config.yml'));

    const piMcp = JSON.parse(fs.readFileSync(path.join(SANDBOX_HOME, '.pi', 'agent', 'mcp.json'), 'utf8'));
    assert.strictEqual(piMcp.mcpServers.aislop.env.AISLOP_NO_HISTORY, '1');
    assert.strictEqual(piMcp.mcpServers.aislop.env.AISLOP_CONFIG_PATH, path.join(SANDBOX_HOME, '.pi', 'agent', 'aislop', 'config.yml'));

    const ompMcp = JSON.parse(fs.readFileSync(path.join(SANDBOX_HOME, '.omp', 'agent', 'mcp.json'), 'utf8'));
    assert.strictEqual(ompMcp.mcpServers.aislop.env.AISLOP_NO_HISTORY, '1');
    assert.strictEqual(ompMcp.mcpServers.aislop.env.AISLOP_CONFIG_PATH, path.join(SANDBOX_HOME, '.omp', 'agent', 'aislop', 'config.yml'));

    const agyMcp = JSON.parse(fs.readFileSync(path.join(SANDBOX_HOME, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
    assert.strictEqual(agyMcp.mcpServers.aislop.env.AISLOP_NO_HISTORY, '1');
    assert.strictEqual(agyMcp.mcpServers.aislop.env.AISLOP_CONFIG_PATH, path.join(SANDBOX_HOME, '.gemini', 'aislop', 'config.yml'));

    // Hooks running in project cwd must not create project files
    const hookEnv = { ...process.env, HOME: SANDBOX_HOME, KONOHA_HOME: SANDBOX_KONOHA_HOME };
    for (const hookRel of ['dist/src/prompt_hook.js', 'dist/src/antigravity_subagent_hook.js', 'dist/src/antigravity_tool_sanitize_hook.js']) {
      const hookPath = path.resolve(__dirname, '..', hookRel);
      const hookRun = spawnSync(process.execPath, [hookPath], {
        cwd: PROJECT_DIR,
        env: hookEnv,
        input: JSON.stringify({ toolCall: { name: 'mcp_konoha_code_status', args: {} }, prompt: 'status check' }),
        encoding: 'utf8'
      });
      assert.strictEqual(hookRun.status, 0, `${hookRel} exited with status ${hookRun.status}: ${hookRun.stderr}`);
    }
    assertZeroProjectPollution(baselineSnapshot, 'Hooks execution');

    // Real aislop scanning resolves per-client global harness config & leaves 0 project files
    const sloppyRel = 'src/sloppy_demo.js';
    fs.writeFileSync(
      path.join(PROJECT_DIR, sloppyRel),
      "'use strict';\nfunction bad() {\n  try { eval('1+1'); } catch (e) {}\n}\nmodule.exports = { bad };\n",
      'utf8'
    );
    git(['add', sloppyRel]);
    git(['commit', '-q', '-m', 'add intentional sloppy fixture']);
    const afterFixtureSnapshot = snapshotTree(PROJECT_DIR);

    const ocPaths = getClientAislopPaths('opencode', { home: SANDBOX_HOME });
    fs.appendFileSync(ocPaths.ignorePath, `\n${sloppyRel}\n`, 'utf8');
    fs.writeFileSync(
      ocPaths.configPath,
      [
        'version: 1',
        'quality:',
        '  knip: off',
        'security:',
        '  audit: false',
        'telemetry:',
        '  enabled: false',
        ''
      ].join('\n'),
      'utf8'
    );

    const resCursor = executeAislopScan(PROJECT_DIR, {
      client: 'cursor',
      home: SANDBOX_HOME,
      konohaHome: SANDBOX_KONOHA_HOME,
      changes: false
    });
    assert.strictEqual(resCursor.configSource.client, 'cursor');
    assert.strictEqual(resCursor.configSource.source, 'client');
    assert.strictEqual(resCursor.configSource.configPath, getClientAislopPaths('cursor', { home: SANDBOX_HOME }).configPath);
    if (resCursor.available) {
      assert.strictEqual(
        resCursor.pass,
        false,
        `Cursor default global config should flag sloppy_demo.js: ${JSON.stringify(resCursor)}`
      );
      assert.ok(
        resCursor.findings.some((f) => String(f.filePath || f.file || '').includes('sloppy_demo.js')),
        `Cursor scan should report diagnostics in sloppy_demo.js: ${JSON.stringify(resCursor.findings)}`
      );
    }

    const resOpencode = executeAislopScan(PROJECT_DIR, {
      client: 'opencode',
      home: SANDBOX_HOME,
      konohaHome: SANDBOX_KONOHA_HOME,
      changes: false
    });
    assert.strictEqual(resOpencode.configSource.client, 'opencode');
    assert.strictEqual(resOpencode.configSource.source, 'client');
    assert.strictEqual(resOpencode.configSource.configPath, ocPaths.configPath);
    if (resOpencode.available) {
      assert.strictEqual(
        resOpencode.pass,
        true,
        `OpenCode global config + .aislopignore excluding sloppy_demo.js should pass: ${JSON.stringify(resOpencode)}`
      );
      assert.strictEqual(resOpencode.score, 100);
    }

    process.env.KONOHA_CLIENT = 'opencode';
    const auditRes = JSON.parse(runAntiSlopAudit({ project_path: PROJECT_DIR, files: ['src/clean.js'] }, 'anbu'));
    assert.strictEqual(auditRes.clean, true, `Clean file audit via active client global config must pass: ${JSON.stringify(auditRes)}`);
    assert.strictEqual(auditRes.score, 100);

    assertZeroProjectPollution(afterFixtureSnapshot, 'Real aislop scan & runAntiSlopAudit');

    console.log('✓ test_zero_project_injection: All assertions passed (0 workspace injections across 8 harnesses).');
  } finally {
    restoreEnv();
    try {
      fs.rmSync(SANDBOX_ROOT, { recursive: true, force: true });
    } catch (_) { /* ignore cleanup error */ }
  }
}

run().catch((err) => {
  console.error(`test_zero_project_injection FAILED: ${err.message}\n${err.stack}`);
  process.exit(1);
});
