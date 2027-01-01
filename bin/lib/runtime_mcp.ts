import { messageOf } from './cli_types.js';


const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const {
  HOME,
  SKILLS_DB_DIR,
  MCP_CONFIG_PATH,
  FILE_TOOLS_MCP_PATH,
  SETTINGS_PATH
} = require('./paths');
const { fileExists, ensureDir, checkPython } = require('./prompt');
const { info, warn, success } = require('./format');
const deployUtils = require('../../src/deploy_utils');
const antigravityManager = require('../../src/antigravity_manager');
const { AISLOP_PACKAGE, buildClientAislopEnv, swallow } = require('@konoha/kernel');

function ensureCoreDirectories() {
  const dirs = [
    path.join(HOME, '.gemini'),
    path.join(HOME, '.agents'),
    SKILLS_DB_DIR,
    path.join(HOME, '.gemini', 'antigravity-cli'),
    path.join(HOME, '.gemini', 'config')
  ];
  dirs.forEach(d => {
    if (!fileExists(d)) {
      ensureDir(d);
    }
  });
}

/** Options the MCP registration entry points accept. */
interface McpRegisterOptions {
  home?: string;
  konohaHome?: string;
  aislop?: boolean;
  allowAutoApprove?: boolean;
  simulateBackupFailure?: boolean;
  [key: string]: unknown;
}
interface McpSettingsFile {
  permissions?: { allow?: string[]; [key: string]: unknown };
  [key: string]: unknown;
}
interface SpawnOptionsLike {
  shell?: boolean;
  env?: Record<string, string | undefined>;
  [key: string]: unknown;
}

function cleanSingleTempDir(d: string, activeScript: string | null, activeCwd: string | null): void {
  const dLower = d.toLowerCase();
  if ((activeScript ?? '').startsWith(dLower) || (activeCwd ?? '').startsWith(dLower)) return;
  if (fileExists(d)) {
    try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch (err) { swallow(err, 'runtime_mcp:clean_temp_dir'); }
  }
}

function getTempDirs(isWin: boolean): string[] {
  if (isWin) {
    const tempDirs = [];
    if (process.env.LOCALAPPDATA) {
      tempDirs.push(
        path.join(process.env.LOCALAPPDATA, 'pnpm', 'store', 'v3', 'tmp'),
        path.join(process.env.LOCALAPPDATA, 'pnpm', 'store', 'v10', 'tmp'),
        path.join(process.env.LOCALAPPDATA, 'pnpm', 'store', 'v11', 'tmp'),
        path.join(process.env.LOCALAPPDATA, 'pnpm-cache')
      );
    }
    if (process.env.TEMP) {
      tempDirs.push(path.join(process.env.TEMP, 'pnpm'), path.join(process.env.TEMP, 'npm-cache'));
    }
    return tempDirs;
  }
  return [
    path.join(os.homedir(), '.cache', 'pnpm'),
    path.join(os.homedir(), '.local', 'share', 'pnpm', 'store', 'v3', 'tmp'),
    path.join(os.homedir(), '.local', 'share', 'pnpm', 'store', 'v10', 'tmp'),
    path.join(os.homedir(), '.local', 'share', 'pnpm', 'store', 'v11', 'tmp'),
    path.join(os.homedir(), 'Library', 'Caches', 'pnpm'),
    path.join(os.homedir(), 'Library', 'pnpm', 'store', 'v11', 'tmp')
  ];
}

function purgePackageCaches({ _ = false } = {}) {
  const isWin = process.platform === 'win32';
  const { env: childEnv } = deployUtils.resolveCompatibleNodeEnv(process.env, { preserveCallerPathOrder: true });
  const tmpCwd = fs.existsSync(os.tmpdir()) ? os.tmpdir() : (fs.existsSync(os.homedir()) ? os.homedir() : undefined);
  const spawnOpts: SpawnOptionsLike = { stdio: 'ignore', timeout: 60000, env: childEnv, ...(tmpCwd ? { cwd: tmpCwd } : {}), windowsHide: true };
  if (isWin) spawnOpts.shell = true;

  try {
    const versionCachePath = path.join(SKILLS_DB_DIR, '.version_cache.json');
    if (fileExists(versionCachePath)) {
      fs.unlinkSync(versionCachePath);
    }
  } catch (err) { swallow(err, 'runtime_mcp:unlink_version_cache'); }

  try {
    const pnpmCmd = isWin ? 'pnpm.cmd' : 'pnpm';
    spawnSync(pnpmCmd, ['store', 'prune'], spawnOpts);
  } catch (err) { swallow(err, 'runtime_mcp:pnpm_prune'); }

  try {
    const npmCmd = isWin ? 'npm.cmd' : 'npm';
    spawnSync(npmCmd, ['cache', 'clean', '--force'], spawnOpts);
  } catch (err) { swallow(err, 'runtime_mcp:npm_cache_clean'); }

  try {
    (require('./upgrade_pm_roots') as { cleanYarnCache: (cmd: string, opts: SpawnOptionsLike) => boolean }).cleanYarnCache(isWin ? 'yarn.cmd' : 'yarn', spawnOpts);
  } catch (err) { swallow(err, 'runtime_mcp:yarn_cache_clean'); }

  try {
    const tempDirs = getTempDirs(isWin);
    const activeScript = (process.argv[1] || '').toLowerCase();
    const activeCwd = process.cwd().toLowerCase();
    for (const d of tempDirs) {
      cleanSingleTempDir(d, activeScript, activeCwd);
    }
  } catch (err) { swallow(err, 'runtime_mcp:clean_temp_dirs'); }
}

interface ResolvedRuntimePaths {
  home: string;
  konohaHome: string;
  mcpConfigPath: string;
  hooksConfigPath: string;
  settingsPath: string;
}

function resolveRuntimePaths(opts: McpRegisterOptions = {}): ResolvedRuntimePaths {
  const home = opts.home || HOME;
  const konohaHome = opts.konohaHome || (opts.home ? path.join(opts.home, '.konoha') : SKILLS_DB_DIR);
  const mcpConfigPath = opts.home ? path.join(opts.home, '.gemini', 'config', 'mcp_config.json') : MCP_CONFIG_PATH;
  const hooksConfigPath = opts.home ? path.join(opts.home, '.gemini', 'config', 'hooks.json') : path.join(home, '.gemini', 'config', 'hooks.json');
  const settingsPath = opts.home ? path.join(opts.home, '.gemini', 'antigravity-cli', 'settings.json') : SETTINGS_PATH;
  return { home, konohaHome, mcpConfigPath, hooksConfigPath, settingsPath };
}

function pruneDisabledCursorMcpServers(enableAislop: boolean, homeDir = HOME): void {
  const cursorMcp = path.join(homeDir, '.cursor', 'mcp.json');
  if (!fileExists(cursorMcp)) return;
  try {
    const curConfig = JSON.parse(fs.readFileSync(cursorMcp, 'utf8'));
    if (!curConfig || !curConfig.mcpServers) return;
    let changed = false;
    if (!enableAislop && curConfig.mcpServers.aislop) {
      delete curConfig.mcpServers.aislop;
      changed = true;
    }
    if (changed) {
      fs.writeFileSync(cursorMcp, JSON.stringify(curConfig, null, 2) + '\n');
    }
  } catch (err) { swallow(err, 'runtime_mcp:prune_cursor_mcp'); }
}

interface McpServerEntry {
  command: string;
  args: unknown[];
  env?: Record<string, string | undefined>;
  autoApprove?: string[];
  [key: string]: unknown;
}
interface McpConfigDocument {
  mcpServers: Record<string, McpServerEntry>;
  [key: string]: unknown;
}

function loadExistingMcpConfig(silent: boolean, mcpConfigPath = MCP_CONFIG_PATH): McpConfigDocument {
  if (!fileExists(mcpConfigPath)) {
    if (!silent) info('Creating new MCP config...');
    return { mcpServers: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf-8'));
    if (!parsed.mcpServers) parsed.mcpServers = {};
    return parsed as McpConfigDocument;
  } catch (err) {
    swallow(err, 'runtime_mcp:parse_mcp_config');
    if (!silent) warn(`Invalid JSON in ${mcpConfigPath}, starting fresh.`);
    return { mcpServers: {} };
  }
}

function registerMcp(
  _python?: string,
  silent = false,
  allowAutoApprove: boolean | McpRegisterOptions = true,
  options: McpRegisterOptions = {}
): Record<string, unknown> {
  let opts: McpRegisterOptions = options;
  let autoApprove = allowAutoApprove;
  if (typeof allowAutoApprove === 'object' && allowAutoApprove !== null) {
    opts = allowAutoApprove;
    autoApprove = opts.allowAutoApprove !== undefined ? opts.allowAutoApprove : true;
  }
  const enableAislop = opts.aislop !== false;
  const rtPaths = resolveRuntimePaths(opts);

  ensureDir(path.dirname(rtPaths.mcpConfigPath));

  if (fileExists(rtPaths.mcpConfigPath)) {
    const { ensureBackupBeforeModify } = require('@konoha/kernel');
    const bakRes = ensureBackupBeforeModify(rtPaths.mcpConfigPath, {
      client: 'antigravity',
      scope: 'global',
      home: rtPaths.home,
      konohaHome: rtPaths.konohaHome,
      simulateBackupFailure: opts.simulateBackupFailure
    });
    if (!silent && bakRes && bakRes.backupPath) {
      info(`Backed up existing [antigravity:global] ${path.basename(rtPaths.mcpConfigPath)} → ${bakRes.backupPath} (verified SHA-256 ✓)`);
    }
  }
  const backupPath = rtPaths.mcpConfigPath + '.back';
  if (fileExists(rtPaths.mcpConfigPath) && !fileExists(backupPath)) {
    fs.copyFileSync(rtPaths.mcpConfigPath, backupPath);
  }

  const config = loadExistingMcpConfig(silent, rtPaths.mcpConfigPath);

  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const aislopConfig: McpServerEntry = {
    command: npxCmd,
    args: ['-y', '-p', AISLOP_PACKAGE, 'aislop-mcp'],
    env: buildClientAislopEnv('antigravity', { home: rtPaths.home, konohaHome: rtPaths.konohaHome }) as Record<string, string | undefined>
  };
  if (autoApprove) {
    aislopConfig.autoApprove = ['aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'];
  }

  const konohaConfig = deployUtils.buildKonohaFilesMcpEntry('execPath', {
    home: rtPaths.home,
    konohaHome: rtPaths.konohaHome
  }) as McpServerEntry | null;
  if (konohaConfig && autoApprove) {
    konohaConfig.autoApprove = deployUtils.KONOHA_CANONICAL_TOOLS
      ? [...deployUtils.KONOHA_CANONICAL_TOOLS]
      : [];
  }

  delete config.mcpServers['semble'];

  if (enableAislop) config.mcpServers['aislop'] = aislopConfig;
  else delete config.mcpServers['aislop'];

  if (konohaConfig) config.mcpServers['konoha'] = konohaConfig;
  delete config.mcpServers['skills-db'];
  delete config.mcpServers['konoha-files'];

  pruneDisabledCursorMcpServers(enableAislop, rtPaths.home);

  if (!silent) {
    const registered = [];
    registered.push("'konoha'");
    if (enableAislop) registered.push("'aislop'");
    success(`Registered ${registered.join(', ')} MCP servers.`);
  }

  fs.writeFileSync(rtPaths.mcpConfigPath, JSON.stringify(config, null, 2) + '\n');
  if (!silent) {
    success(`Merged Konoha servers into: ${rtPaths.mcpConfigPath}`);
  }

  if (autoApprove) {
    registerPermissions(silent, { home: rtPaths.home, konohaHome: rtPaths.konohaHome });
  }

  return { ok: true, path: rtPaths.mcpConfigPath, servers: Object.keys(config.mcpServers) };
}

function registerPermissions(silent = false, options: McpRegisterOptions = {}) {
  antigravityManager.ensureAntigravityPermissions(silent, options);
}

function unregisterSettingsFile(settingsPath: string, requiredGrants: string[], silent: boolean): void {
  if (!fileExists(settingsPath)) return;
  let settings: McpSettingsFile = {};
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) as McpSettingsFile;
  } catch {
    return;
  }

  const allowArr = Array.isArray(settings.permissions?.allow) ? settings.permissions.allow : [];
  if (allowArr.length === 0) return;

  const initialLength = allowArr.length;
  const filtered = allowArr.filter((grant: string) => !requiredGrants.includes(grant));

  if (filtered.length !== initialLength) {
    if (settings.permissions) settings.permissions.allow = filtered;
    try {
      fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
      if (!silent) success(`Removed command permissions from: ${settingsPath}`);
    } catch (e) {
      if (!silent) warn(`Could not update settings.json: ${messageOf(e)}`);
    }
  }
}

function unregisterPermissions(silent = false, options: McpRegisterOptions = {}) {
  const rtPaths = resolveRuntimePaths(options);
  const settingsPaths = [
    rtPaths.settingsPath,
    path.join(rtPaths.home, '.gemini', 'settings.json')
  ];

  const requiredGrants = [
    'command(node dist/bin/cli.js)',
    'command(node bin/cli.js)',
    'command(konoha)',
    'command(node "' + path.join(rtPaths.konohaHome, 'dist', 'src', 'prompt_hook.js') + '")',
    'mcp(konoha-files/read_file_head)',
    'mcp(konoha-files/read_file_range)',
    'mcp(konoha-files/file_info)',
    'mcp(konoha-files/token_efficient_grep)',
    'mcp(konoha-files/get_file_structure)',
    'mcp(konoha-files/find_files_clean)',
    'mcp(konoha-files/*)',
    'mcp(konoha/find_skill)',
    'mcp(konoha/list_skills)',
    'mcp(konoha/get_skill)',
    'mcp(konoha/optimize_report)',
    'mcp(konoha/*)',
    'mcp(konoha/read_file_head)',
    'mcp(konoha/read_file_range)',
    'mcp(konoha/file_info)',
    'mcp(konoha/token_efficient_grep)',
    'mcp(konoha/get_file_structure)',
    'mcp(konoha/find_files_clean)',
    'mcp(konoha/find_skill)',
    'mcp(konoha/list_skills)',
    'mcp(konoha/get_skill)',
    'mcp(konoha/optimize_report)',
    'mcp(konoha/build_from_source)',
    'mcp(konoha/build_from_text)',
    'mcp(konoha/*)'
  ];

  for (const settingsPath of settingsPaths) {
    unregisterSettingsFile(settingsPath, requiredGrants, silent);
  }
}

function readHooksConfig(configPath: string): Record<string, unknown> {
  if (!fileExists(configPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  } catch (_) {
    try {
      fs.copyFileSync(configPath, configPath + '.corrupt-' + Date.now());
      warn(`Existing hooks.json was invalid JSON — backed up to ${configPath}.corrupt-*`);
    } catch (err) { swallow(err, 'runtime_mcp:backup_corrupt_hooks'); }
    return {};
  }
}

function quotePath(p: string): string {
  if (typeof p !== 'string') return '""';
  const trimmed = p.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed;
  return `"${trimmed}"`;
}

function applyPromptAndSanitizeHooks(config: Record<string, unknown>, konohaHome = SKILLS_DB_DIR): void {
  const runtimeDistSrc = path.join(konohaHome, 'dist', 'src');
  const promptHookPath = path.join(runtimeDistSrc, 'prompt_hook.js');
  const subagentHookPath = path.join(runtimeDistSrc, 'antigravity_subagent_hook.js');
  const sanitizeHookPath = path.join(runtimeDistSrc, 'antigravity_tool_sanitize_hook.js');

  const execPath = process.execPath;
  delete config['konoha-subagent-hook'];
  config['konoha-prompt-hook'] = {
    PreInvocation: [
      { type: 'command', command: `${quotePath(execPath)} ${quotePath(subagentHookPath)}` },
      { type: 'command', command: `${quotePath(execPath)} ${quotePath(promptHookPath)}` },
    ],
  };
  const sanitizeCmd = `${quotePath(execPath)} ${quotePath(sanitizeHookPath)}`;
  config['konoha-tool-sanitize'] = {
    PreToolUse: [{
      matcher: 'define_subagent|invoke_subagent|read_file|view_file|run_command|grep_search|list_dir|find_by_name|file_search|view_file_outline|view_symbol|Read|ReadFile|View|Grep|Glob|Search',
      hooks: [{ type: 'command', command: sanitizeCmd, timeout: 10 }]
    }],
    PostToolUse: [{ matcher: '.*', hooks: [{ type: 'command', command: sanitizeCmd, timeout: 10 }] }]
  };
}

function registerHooks(silent = false, allowHooks?: boolean, options: McpRegisterOptions = {}): void {
  const rtPaths = resolveRuntimePaths(options);
  const HOOKS_CONFIG_PATH = rtPaths.hooksConfigPath;
  ensureDir(path.dirname(HOOKS_CONFIG_PATH));

  const config = readHooksConfig(HOOKS_CONFIG_PATH);
  const hookExists = config['konoha-prompt-hook'] !== undefined;
  const sanitizeExists = config['konoha-tool-sanitize'] !== undefined;
  const legacySubagentHook = config['konoha-subagent-hook'] !== undefined;
  let shouldWrite = false;

  if (allowHooks === true || (allowHooks === undefined && hookExists)) {
    applyPromptAndSanitizeHooks(config, rtPaths.konohaHome);
    shouldWrite = true;
  } else if (allowHooks === false) {
    if (hookExists) { delete config['konoha-prompt-hook']; shouldWrite = true; }
    if (sanitizeExists) { delete config['konoha-tool-sanitize']; shouldWrite = true; }
    if (legacySubagentHook) { delete config['konoha-subagent-hook']; shouldWrite = true; }
  }

  if (!shouldWrite) return;
  if (fileExists(HOOKS_CONFIG_PATH)) {
    const { ensureBackupBeforeModify } = require('@konoha/kernel');
    ensureBackupBeforeModify(HOOKS_CONFIG_PATH, { client: 'antigravity', scope: 'global', home: rtPaths.home, konohaHome: rtPaths.konohaHome });
  }
  try {
    fs.writeFileSync(HOOKS_CONFIG_PATH, JSON.stringify(config, null, 2) + '\n');
    if (!silent) {
      success(allowHooks === false ? `Removed prompt hook from: ${HOOKS_CONFIG_PATH}` : `Registered prompt hook in: ${HOOKS_CONFIG_PATH}`);
    }
  } catch (e) {
    if (!silent) warn(`Could not update hooks.json: ${messageOf(e)}`);
  }
}

interface SmokeParsedOutput {
  initializeOk: boolean;
  tools: unknown[] | null;
}

function parseSmokeStdout(stdout: string): SmokeParsedOutput {
  const lines = (stdout || '').trim().split(/\r?\n/).filter(Boolean);
  let initializeOk = false;
  let tools: unknown[] | null = null;
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as {
        id?: unknown;
        result?: { tools?: unknown[] } | null;
        error?: unknown;
      };
      if (!parsed || typeof parsed !== 'object') continue;
      if (parsed.id === 1 && parsed.result && !parsed.error) {
        initializeOk = true;
      }
      if (parsed.id === 2 && !parsed.error && Array.isArray(parsed.result?.tools)) {
        tools = parsed.result.tools;
      }
    } catch (_) { /* ignore non-JSON stdout noise */ }
  }
  return { initializeOk, tools };
}

type RuntimeBootStage =
  | 'spawn_error'
  | 'startup_timeout'
  | 'missing_initialize'
  | 'missing_tools_list'
  | 'insufficient_tools'
  | 'premature_exit';

interface SmokeRunResult {
  status: number | null;
  stdout?: string | null;
  stderr?: string | null;
  error?: (Error & { code?: string }) | null;
  pid?: number;
}

interface SmokeOptions {
  timeoutMs?: number;
  serverPath?: string;
  minTools?: number;
  env?: Record<string, string | undefined>;
  probeRunner?: (command: string, args: string[], spawnOpts: Record<string, unknown>) => SmokeRunResult;
  killTree?: (pid: number) => void;
}

interface SmokeTestResult {
  ok: boolean;
  error?: string;
  toolCount?: number;
  stage?: RuntimeBootStage;
  initializeOk?: boolean;
  durationMs?: number;
}

function terminateProcessTree(pid: number | undefined, killTreeFn?: (pid: number) => void): void {
  if (typeof pid !== 'number' || !Number.isFinite(pid) || pid <= 0) return;
  if (typeof killTreeFn === 'function') {
    try {
      killTreeFn(pid);
    } catch (err) {
      swallow(err, 'runtime_mcp:kill_tree');
    }
    return;
  }
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000
      });
    } catch (err) {
      swallow(err, 'runtime_mcp:taskkill');
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (groupErr) {
    swallow(groupErr, 'runtime_mcp:kill_pgroup_sigkill');
    try {
      process.kill(pid, 'SIGKILL');
    } catch (err) {
      swallow(err, 'runtime_mcp:kill_sigkill');
    }
  }
}

/**
 * Boot the deployed MCP server over stdio and require a tools/list answer.
 * `timeoutMs` bounds the probe so an upgrade never hangs on a wedged server;
 * `serverPath` lets a caller probe a runtime mirror other than ~/.konoha.
 *
 * The child runs with `cwd` at the runtime root and without `NODE_PATH` or
 * `KONOHA_*` project pointers: `tests/run_all.ts` exports `NODE_PATH` into every
 * suite, which would let a deleted workspace package resolve from the golden
 * seed and hide a broken mirror (CI shard 9/10, run 47594467664).
 */
function smokeChildEnv(extraEnv?: Record<string, string | undefined>): Record<string, string> {
  const cleanEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (upper === 'NODE_PATH' || upper === 'KONOHA_DAEMON') continue;
    if (upper.startsWith('KONOHA_') && /(?:PROJECT|WORKSPACE|SKILLS_DB|DB_PATH|HOME|SOURCE_ROOT)/.test(upper)) continue;
    cleanEnv[key] = value;
  }
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      if (value === undefined) delete cleanEnv[key];
      else cleanEnv[key] = value;
    }
  }
  return cleanEnv;
}

function smokeTestKonohaFilesMcp(useLauncher = false, options: SmokeOptions = {}): SmokeTestResult {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs || 60000;
  const serverPath = options.serverPath || FILE_TOOLS_MCP_PATH;
  const minTools = typeof options.minTools === 'number' ? options.minTools : 4;
  if (!fileExists(serverPath)) {
    return {
      ok: false,
      error: `${serverPath} missing`,
      stage: 'spawn_error',
      initializeOk: false,
      durationMs: Date.now() - startedAt
    };
  }

  const cleanEnv = smokeChildEnv(options.env);
  // Pin cwd to the runtime root: the server walks up from cwd looking for
  // packages/*/dist, so a repo cwd would resolve a package the mirror lost.
  const childCwd = path.dirname(path.dirname(path.dirname(serverPath)));

  const input = [
    JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'konoha-smoke', version: '2.2.1' } }
    }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    ''
  ].join('\n');

  const spawnWithTreeTimeout = (cmd: string, cmdArgs: string[], opts: Record<string, unknown>): SmokeRunResult => {
    const supTimeoutMs = typeof opts.timeout === 'number' && opts.timeout > 0 ? opts.timeout : timeoutMs;
    const supervisorScript = [
      'const { spawn, spawnSync } = require("child_process"); const cfg = JSON.parse(process.argv[1]), isWin = process.platform === "win32"; let stdout = "", stderr = "", timedOut = false, spawnErr = null, finished = false; const child = spawn(cfg.cmd, cfg.args, { cwd: cfg.cwd, env: process.env, detached: !isWin, windowsHide: cfg.windowsHide !== false, stdio: ["pipe", "pipe", "pipe"] });',
      'if (child.stdin) { child.stdin.on("error", (e) => { void e; }); process.stdin.pipe(child.stdin); } if (child.stdout) { child.stdout.setEncoding("utf8"); child.stdout.on("data", (d) => { stdout += d; }); } if (child.stderr) { child.stderr.setEncoding("utf8"); child.stderr.on("data", (d) => { stderr += d; }); }',
      'const killTree = (pid) => { if (!pid || pid <= 0) return; if (isWin) { try { spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 5000 }); } catch (e) { void e; } return; } try { process.kill(-pid, "SIGKILL"); } catch (e) { void e; try { process.kill(pid, "SIGKILL"); } catch (e2) { void e2; } } };',
      'const finish = (code) => { if (finished) return; finished = true; clearTimeout(timer); process.stdout.write(JSON.stringify({ status: timedOut ? null : code, stdout, stderr, pid: child.pid, timedOut, errorCode: spawnErr ? spawnErr.code : (timedOut ? "ETIMEDOUT" : undefined), errorMessage: spawnErr ? spawnErr.message : (timedOut ? "ETIMEDOUT" : undefined) })); }; const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, cfg.timeoutMs); child.on("error", (err) => { spawnErr = err; finish(null); }); child.on("close", (code) => { finish(code); });'
    ].join('\n');
    const payload = JSON.stringify({ cmd, args: cmdArgs, timeoutMs: supTimeoutMs, cwd: opts.cwd, windowsHide: opts.windowsHide !== false });
    const supRun = spawnSync(process.execPath, ['-e', supervisorScript, payload], { input: opts.input, encoding: 'utf-8', env: opts.env, windowsHide: true, timeout: supTimeoutMs + 5000 });
    if (supRun.error || supRun.status !== 0) return { status: supRun.status, stdout: supRun.stdout, stderr: supRun.stderr, error: supRun.error || new Error(String(supRun.stderr || 'smoke supervisor failed')), pid: supRun.pid };
    try {
      const parsed = JSON.parse(String(supRun.stdout || '')) as { status: number | null; stdout?: string; stderr?: string; pid?: number; errorCode?: string; errorMessage?: string };
      const errObj = parsed.errorCode || parsed.errorMessage ? Object.assign(new Error(parsed.errorMessage || parsed.errorCode || 'smoke error'), parsed.errorCode ? { code: parsed.errorCode } : {}) : null;
      return { status: typeof parsed.status === 'number' ? parsed.status : null, stdout: parsed.stdout ?? '', stderr: parsed.stderr ?? '', error: errObj, pid: typeof parsed.pid === 'number' ? parsed.pid : undefined };
    } catch (err) {
      swallow(err, 'runtime_mcp:supervisor_parse');
      return { status: null, stdout: supRun.stdout, stderr: supRun.stderr, error: err instanceof Error ? err : new Error(String(err)), pid: supRun.pid };
    }
  };

  const execRunner = (cmd: string, cmdArgs: string[], opts: Record<string, unknown>): SmokeRunResult => {
    if (typeof options.probeRunner === 'function') {
      return options.probeRunner(cmd, cmdArgs, opts);
    }
    return spawnWithTreeTimeout(cmd, cmdArgs, opts);
  };

  let run: SmokeRunResult | undefined;
  let usedLauncher = false;
  if (useLauncher) {
    const entry = deployUtils.buildKonohaFilesMcpEntry('execPath');
    if (entry) {
      usedLauncher = true;
      run = execRunner(entry.command, entry.args, {
        input, encoding: 'utf-8', timeout: timeoutMs, env: cleanEnv, killSignal: 'SIGKILL', cwd: childCwd, windowsHide: true
      });
    }
  }
  if (!usedLauncher && !run) {
    // spawnSync kills the child on timeout, and terminateProcessTree cleans up any remaining tree.
    run = execRunner(process.execPath, [serverPath], {
      input, encoding: 'utf-8', timeout: timeoutMs, env: cleanEnv, killSignal: 'SIGKILL', cwd: childCwd, windowsHide: true
    });
  }

  if (!run || run.status !== 0) {
    const timedOut = Boolean(run?.error && (run.error as { code?: string }).code === 'ETIMEDOUT');
    if (timedOut) {
      terminateProcessTree(run?.pid, options.killTree);
    }
    const stderrLines = String(run?.stderr || '').split(/\r?\n/).map((l: string) => l.trim()).filter(Boolean);
    // A MODULE_NOT_FOUND dump leads with a file:line frame; the cause is the Error line.
    const causeLine = stderrLines.find((l: string) => /^(?:Error|TypeError|RangeError|SyntaxError):|Cannot find module/.test(l));
    const stage: RuntimeBootStage = timedOut ? 'startup_timeout' : ((!run || run.error) ? 'spawn_error' : 'premature_exit');
    const errText = timedOut
      ? `no initialize/tools/list answer within ${timeoutMs}ms`
      : (run ? (causeLine || stderrLines[0] || run.error?.message || `exit code ${run.status}`) : 'smoke command failed');
    return {
      ok: false,
      error: usedLauncher ? `launcher failed: ${errText}` : errText,
      stage,
      initializeOk: false,
      durationMs: Date.now() - startedAt
    };
  }

  const { initializeOk, tools } = parseSmokeStdout(String(run.stdout || ''));
  if (!initializeOk) {
    return {
      ok: false,
      error: 'missing initialize response (id: 1)',
      stage: 'missing_initialize',
      initializeOk: false,
      durationMs: Date.now() - startedAt
    };
  }
  if (!Array.isArray(tools)) {
    return {
      ok: false,
      error: 'missing tools/list response (id: 2)',
      stage: 'missing_tools_list',
      initializeOk: true,
      durationMs: Date.now() - startedAt
    };
  }
  if (tools.length < minTools) {
    return {
      ok: false,
      error: `tools/list returned ${tools.length} tools`,
      stage: 'insufficient_tools',
      toolCount: tools.length,
      initializeOk: true,
      durationMs: Date.now() - startedAt
    };
  }
  return {
    ok: true,
    toolCount: tools.length,
    initializeOk: true,
    durationMs: Date.now() - startedAt
  };
}

function installFileTools(silent = true) {
  const python = checkPython();
  const ok = deployUtils.installFileTools(silent, python);
  if (!silent && ok) {
    success(`File tools installed: ${FILE_TOOLS_MCP_PATH}`);
  }
  return ok;
}

export { ensureCoreDirectories, purgePackageCaches, registerMcp, registerPermissions, unregisterPermissions, registerHooks, smokeTestKonohaFilesMcp, installFileTools, parseSmokeStdout, terminateProcessTree };
export type { RuntimeBootStage, SmokeOptions, SmokeRunResult, SmokeTestResult };
