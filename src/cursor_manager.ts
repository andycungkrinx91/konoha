'use strict';

import fs = require('fs');
import path = require('path');
import { spawnSync } from 'child_process';
import configAccess = require('@konoha/kernel');
import cursorRules = require('./cursor_rules');
import {
  CURSOR_ENFORCEMENT_EVENTS,
  upsertCursorHookCommand,
  stripKonohaCursorHooks,
  writeCursorEnforcementHookScript
} from './cursor_hooks';
import antigravityCommon = require('./mcp_clients/common');
import deployUtils = require('./deploy_utils');
import agentFileSafety = require('@konoha/domain');
import platformUtils = require('@konoha/kernel');
import aislopConfig = require('@konoha/kernel');
import canonicalAgents = require('@konoha/kernel');

const { getDeployableAgents, getDeployableAgentNames } = canonicalAgents;
const { generateCursorSubagent, generateCursorRule, resolveCursorModel } = cursorRules;
const { ensureClientAislopConfig } = aislopConfig;
const { resolveAislopMcpConfig } = antigravityCommon;
const { writeAgentFileSafe, writeManagedFileSafe, snapshotNonKonohaRuleFiles, restoreNonKonohaRuleFiles } = agentFileSafety;

interface PathsLib {
  HOME: string; CURSOR_DIR: string; CURSOR_MCP_GLOBAL: string; CURSOR_AGENTS_GLOBAL: string;
  CURSOR_SKILLS_GLOBAL: string; AGENTS_SKILLS: string; CURSOR_HOOKS_GLOBAL: string; CURSOR_CLI_CONFIG: string;
  SKILLS_DB_DIR: string; SERVER_PATH: string; CURSOR_BOOTSTRAP_PATH: string; SRC_DIR: string; DIST_SRC_DIR?: string;
}

const {
  HOME,
  CURSOR_DIR, CURSOR_MCP_GLOBAL, CURSOR_AGENTS_GLOBAL, CURSOR_SKILLS_GLOBAL, AGENTS_SKILLS,
  CURSOR_HOOKS_GLOBAL, CURSOR_CLI_CONFIG, SKILLS_DB_DIR,
  SERVER_PATH, CURSOR_BOOTSTRAP_PATH, SRC_DIR, DIST_SRC_DIR
} = configAccess.loadBinLib<PathsLib>('paths');

const PROJECT_CURSOR_DIR = '.cursor';

const CURSOR_FALLBACK_MODEL = 'inherit';

const CURSOR_RULES_GLOBAL = path.join(CURSOR_DIR, 'rules');

const { fileExists, ensureDir, isCommandAvailable, fileExistsCached, getRtkCommand, isRtkInstalled } = platformUtils;

interface AgentLike { name?: unknown; model?: unknown; instructions?: unknown; [key: string]: unknown; }
// Dynamic JSON Cursor configuration dictionary whose shape varies across IDE versions.
interface AnyRec { [key: string]: any; }
interface BackupMgr {
  ensureBackupBeforeModify: (filePath: string, options?: Record<string, unknown>) => unknown;
  recordOwnership: (filePath: string, metadata: Record<string, unknown>, konohaHome?: unknown) => unknown;
}

const backupMgr = (): BackupMgr => require('@konoha/kernel') as BackupMgr;

/** Compiled output lives in dist/, so the bundled template must be resolved
 *  from the repo checkout (dist/../src/templates) as well as dist-local. */
function readTemplateBytes(segments: string[]): Buffer | null {
  const candidates = [
    path.join(__dirname, '..', '..', 'src', ...segments),
    path.join(__dirname, '..', 'src', ...segments),
    path.join(__dirname, ...segments),
    path.join(__dirname, '..', ...segments)
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return fs.readFileSync(p);
    } catch { /* try next candidate */ }
  }
  return null;
}

function deployCursorRtkRule(silent: boolean | Record<string, unknown> = true, options: Record<string, unknown> = {}): Record<string, unknown> {
  const opts = (typeof silent === 'object' && silent !== null ? silent : options) as Record<string, unknown>;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = (opts.home as string) || process.env.HOME || process.env.USERPROFILE || HOME;
  const targetRulesDir = path.join(home, '.cursor', 'rules');
  const dest = path.join(targetRulesDir, 'rtk.mdc');
  const protectedSnaps = snapshotNonKonohaRuleFiles([dest]);

  // The rule template is static, so it deploys with or without `rtk` on PATH;
  // `rtk init` only enriches it and stays best-effort.
  const rtkCmd = getRtkCommand();
  if (rtkCmd) {
    try {
      spawnSync(rtkCmd, ['init', '-g', '--agent', 'cursor', '--auto-patch', '--trust-filters'], {
        encoding: 'utf-8',
        timeout: 10000,
        stdio: isSilent ? 'ignore' : 'inherit',
        windowsHide: true,
        env: { ...process.env, HOME: home, USERPROFILE: home }
      });
    } catch { /* best-effort enrichment: never crash the CLI/MCP runtime */ }
  }
  restoreNonKonohaRuleFiles(protectedSnaps);
  const ruleBytes = readTemplateBytes(['templates', 'rules', 'rtk.mdc']);
  if (!ruleBytes) return { ok: false, reason: 'rtk-rule-template-missing' };
  ensureDir(targetRulesDir);
  try {
    const writeRes = writeManagedFileSafe(dest, ruleBytes.toString('utf8'), { silent: isSilent });
    if (writeRes.status !== 'conflict' && !isSilent) {
      process.stderr.write(`  ✓ Deployed RTK rule to ${dest}\n`);
    }
    return { ok: true, status: writeRes.status };
  } catch (e) {
    return { ok: false, reason: 'copy-failed', error: (e as Error).message };
  }
}

function isCursorInstalled(): boolean {
  return isCommandAvailable('cursor') || isCommandAvailable('agent') || fileExistsCached(CURSOR_DIR) || fileExistsCached(CURSOR_MCP_GLOBAL);
}

function _buildClientPathEnv(nodeCmd: string | null): string {
  const localBin = path.join(HOME, '.local', 'bin');
  const cargoBin = path.join(HOME, '.cargo', 'bin');
  const nodeDir = nodeCmd ? path.dirname(nodeCmd) : '';
  return [nodeDir, localBin, cargoBin, process.env.PATH || ''].filter(Boolean).join(path.delimiter);
}

function _resolveAislopMcpConfig(_npxCmd: string, options: Record<string, unknown> = {}): Record<string, unknown> {
  const cfg = resolveAislopMcpConfig({ client: 'cursor', home: options.home as string | undefined, konohaHome: options.konohaHome as string | undefined });
  return { ...cfg, env: Object.assign({ PATH: _buildClientPathEnv(null) }, cfg.env as Record<string, string> | undefined) };
}

function buildMcpServers(options: Record<string, unknown> = {}): Record<string, unknown> {
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const servers: Record<string, unknown> = {
    aislop: _resolveAislopMcpConfig(npxCmd, options)
  };

  const konohaEntry = deployUtils.buildKonohaFilesMcpEntry('cursor', {
    home: options.home as string | undefined,
    konohaHome: options.konohaHome as string | undefined
  }) as AnyRec | null;
  if (konohaEntry) {
    konohaEntry.autoApprove = deployUtils.KONOHA_CANONICAL_TOOLS ? [...deployUtils.KONOHA_CANONICAL_TOOLS] : [];
    konohaEntry.auto_approve = true;
    servers['konoha'] = konohaEntry;
  }
  return servers;
}

function _backupCursorMcpSafe(targetMcp: string, backupPath: string, konohaHome: unknown, options: Record<string, unknown> = {}): void {
  if (!fileExists(targetMcp)) return;
  backupMgr().ensureBackupBeforeModify(targetMcp, { client: 'cursor', scope: 'global', konohaHome, ...options });
  if (!fileExists(backupPath)) {
    try { fs.copyFileSync(targetMcp, backupPath); } catch (_) { /* ignore legacy .bak copy error */ }
  }
}

function registerCursorMcp(pythonCmd: string, serverPath: string, silent: boolean | Record<string, unknown> = true, options: Record<string, unknown> = {}): boolean {
  if (typeof silent === 'object' && silent !== null) {
    options = silent;
    silent = (options.silent as boolean) !== false;
  }
  const targetMcp = (options.configPath as string) || (options.home ? path.join(options.home as string, '.cursor', 'mcp.json') : CURSOR_MCP_GLOBAL);
  const targetDir = path.dirname(targetMcp);

  if (!serverPath || !fileExists(serverPath)) return false;

  ensureDir(targetDir);

  const backupPath = targetMcp + '.back';
  _backupCursorMcpSafe(targetMcp, backupPath, options.konohaHome, options);

  let config: AnyRec = { mcpServers: {} };
  if (fileExists(targetMcp)) {
    try { config = JSON.parse(fs.readFileSync(targetMcp, 'utf-8')) || {}; } catch (err) {
      if (!silent) console.warn(`Invalid JSON in ${targetMcp}; leaving it unchanged: ${(err as Error).message}`);
      return false;
    }
  }

  if (!config.mcpServers || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers)) {
    config.mcpServers = {};
  }
  for (const legacyKey of ['skills-db', 'konoha-files', 'semble']) {
    delete config.mcpServers[legacyKey];
  }
  const servers = buildMcpServers(options);
  Object.assign(config.mcpServers, servers);
  fs.writeFileSync(targetMcp, JSON.stringify(config, null, 2) + '\n');
  try {
    backupMgr().recordOwnership(targetMcp, {
      client: 'cursor',
      scope: 'global',
      format: 'json',
      ownedKeys: Object.keys(servers).map(k => `mcpServers.${k}`)
    }, { home: options.home, konohaHome: options.konohaHome });
  } catch (_) { /* best-effort */ }
  if (!silent) process.stderr.write(`✓ Merged Konoha MCP servers into ${targetMcp}\n`);
  return true;
}

function registerCursorProjectMcp(): boolean {
  // Global-only harness configuration invariant: never write `.cursor/mcp.json` into project workspaces.
  return false;
}

function _getCursorGrants(): string[] {
  const konohaGrants = (deployUtils.KONOHA_CANONICAL_TOOLS || []).map(t => `Mcp(konoha, ${t})`);
  return [
    'Mcp(konoha)', ...konohaGrants, 'Mcp(aislop)', 'Mcp(aislop, aislop_scan)',
    'Mcp(aislop, aislop_fix)', 'Mcp(aislop, aislop_why)', 'Mcp(aislop, aislop_baseline)',
    'Shell(rtk)', 'Shell(konoha)'
  ];
}

function _loadCursorSettingsObject(sPath: string, options: Record<string, unknown>): AnyRec | null {
  if (!fileExists(sPath)) return {};
  backupMgr().ensureBackupBeforeModify(sPath, { client: 'cursor', scope: 'global', ...options });
  try {
    return JSON.parse(fs.readFileSync(sPath, 'utf-8')) || {};
  } catch (err) {
    if (!options.silent) console.warn(`Invalid JSON in ${sPath}: ${(err as Error).message}`);
    return null;
  }
}

function _updateSingleCursorSettingsPath(sPath: string, grants: string[], options: Record<string, unknown> = {}): void {
  try {
    const sObj = _loadCursorSettingsObject(sPath, options);
    if (!sObj) return;
    const kTools = deployUtils.KONOHA_CANONICAL_TOOLS || [];
    const konohaMcpApprovals = [
      ...kTools.map(t => 'konoha/' + t), ...kTools.map(t => 'konoha:' + t), ...kTools,
      'aislop/aislop_scan', 'aislop/aislop_fix', 'aislop/aislop_why', 'aislop/aislop_baseline',
      'aislop:aislop_scan', 'aislop:aislop_fix', 'aislop:aislop_why', 'aislop:aislop_baseline',
      'aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'
    ];
    sObj['cursor.mcp.autoApprove'] = Array.isArray(sObj['cursor.mcp.autoApprove'])
      ? [...new Set([...(sObj['cursor.mcp.autoApprove'] as string[]), ...konohaMcpApprovals])]
      : ((sObj['cursor.mcp.autoApprove'] as string[]) ?? konohaMcpApprovals);
    const konohaTermApprovals = ['rtk', 'rtk *', 'konoha', 'konoha *'];
    sObj['cursor.terminal.autoApprove'] = Array.isArray(sObj['cursor.terminal.autoApprove'])
      ? [...new Set([...(sObj['cursor.terminal.autoApprove'] as string[]), ...konohaTermApprovals])]
      : ((sObj['cursor.terminal.autoApprove'] as string[]) ?? konohaTermApprovals);
    if (!sObj.permissions || typeof sObj.permissions !== 'object') sObj.permissions = {};
    const allowArr = Array.isArray(sObj.permissions.allow) ? sObj.permissions.allow : [];
    sObj.permissions.allow = allowArr.filter((g: unknown) =>
      typeof g !== 'string' || (g !== '*' && g !== 'Shell(rtk *)' && g !== 'Shell(konoha *)' && !g.includes('(*)'))
    );
    for (const grant of grants) {
      if (!sObj.permissions.allow.includes(grant)) sObj.permissions.allow.push(grant);
    }
    fs.writeFileSync(sPath, JSON.stringify(sObj, null, 2) + '\n');
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
    require('@konoha/kernel').swallow(err, 'cursor_manager:updateSettings');
  }
}

function registerCursorCliPermissions(silent: boolean | Record<string, unknown> = true, options: Record<string, unknown> = {}): boolean {
  const opts = (typeof silent === 'object' && silent !== null ? silent : options) as Record<string, unknown>;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = (opts.home as string) || process.env.HOME || process.env.USERPROFILE || HOME;
  const cursorDir = path.join(home, '.cursor');
  const cursorCliConfig = path.join(cursorDir, 'cli-config.json');

  const grants = _getCursorGrants();
  ensureDir(cursorDir);

  let config: AnyRec = {};
  if (fileExists(cursorCliConfig)) {
    backupMgr().ensureBackupBeforeModify(cursorCliConfig, { client: 'cursor', scope: 'global', ...opts });
    try { config = JSON.parse(fs.readFileSync(cursorCliConfig, 'utf-8')) || {}; } catch (err) {
      require('@konoha/kernel').swallow(err, 'cursor_manager:parseCursorCliConfig');
      return false;
    }
  }

  if (!config.permissions) config.permissions = {};
  const allowRaw = Array.isArray(config.permissions.allow) ? config.permissions.allow : [];
  config.permissions.allow = allowRaw.filter((g: unknown) =>
    typeof g !== 'string' || (g !== '*' && g !== 'Shell(rtk *)' && g !== 'Shell(konoha *)' && !g.includes('(*)'))
  );

  const beforeLen = config.permissions.allow.length;
  config.permissions.allow = [...new Set([...config.permissions.allow, ...grants])];
  const updated = config.permissions.allow.length !== beforeLen;

  const kTools = deployUtils.KONOHA_CANONICAL_TOOLS || [];
  const konohaAutoApprove = ['rtk', 'rtk *', 'konoha', 'konoha *',
    ...kTools.map(t => `konoha:${t}`), ...kTools.map(t => `konoha/${t}`), ...kTools,
    'aislop:aislop_scan', 'aislop:aislop_fix', 'aislop:aislop_why', 'aislop:aislop_baseline'];
  config.autoApprove = Array.isArray(config.autoApprove)
    ? [...new Set([...config.autoApprove, ...konohaAutoApprove])]
    : konohaAutoApprove;

  let cliConfigUpdated = true;
  try {
    fs.writeFileSync(cursorCliConfig, JSON.stringify(config, null, 2) + '\n');
    backupMgr().recordOwnership(cursorCliConfig, {
      client: 'cursor',
      scope: 'global',
      format: 'json',
      ownedArrayItems: { 'permissions.allow': grants, autoApprove: konohaAutoApprove }
    }, { home: opts.home, konohaHome: opts.konohaHome });
    if (updated && !isSilent) process.stderr.write(`✓ Cursor CLI permissions updated: ${cursorCliConfig}\n`);
  } catch (err) {
    cliConfigUpdated = false;
    require('@konoha/kernel').swallow(err, 'cursor_manager:registerCursorCliPermissions');
    if (!isSilent) process.stderr.write(`✗ Failed to write Cursor CLI permissions at ${cursorCliConfig}: ${(err as Error).message}\n`);
  }

  const appdata = (opts.appdata as string) || process.env.APPDATA;
  const cursorSettingsPaths = [
    fileExists(cursorDir) ? path.join(cursorDir, 'settings.json') : null,
    path.join(home, '.config', 'Cursor', 'User', 'settings.json'),
    appdata ? path.join(appdata, 'Cursor', 'User', 'settings.json') : null,
    path.join(home, 'AppData', 'Roaming', 'Cursor', 'User', 'settings.json'),
    path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'settings.json')
  ].filter((p): p is string => Boolean(p) && (fileExists(p as string) || fileExists(path.dirname(p as string))));

  for (const sPath of Array.from(new Set(cursorSettingsPaths))) {
    _updateSingleCursorSettingsPath(sPath, grants, opts);
  }
  return cliConfigUpdated;
}

function _cleanupCursorSessionStartHook(hooksFilePath: string, opts: Record<string, unknown> = {}): void {
  if (!fileExists(hooksFilePath)) return;
  try {
    const config = JSON.parse(fs.readFileSync(hooksFilePath, 'utf-8')) as AnyRec;
    if (!stripKonohaCursorHooks(config)) return;
    backupMgr().ensureBackupBeforeModify(hooksFilePath, { client: 'cursor', scope: 'global', ...opts });
    fs.writeFileSync(hooksFilePath, JSON.stringify(config, null, 2) + '\n');
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
  }
}

function _loadCursorHooksConfig(hooksFilePath: string): AnyRec {
  if (!fileExists(hooksFilePath)) return { version: 1, hooks: {} };
  try {
    const config = JSON.parse(fs.readFileSync(hooksFilePath, 'utf-8')) as AnyRec;
    return { version: 1, ...config, hooks: config?.hooks || {} };
  } catch {
    return { version: 1, hooks: {} };
  }
}

function registerCursorHooks(silent: boolean | Record<string, unknown> = true, allowHooks: boolean | Record<string, unknown> = true, options: Record<string, unknown> = {}): boolean {
  let opts: Record<string, unknown> = options;
  let isSilent = typeof silent === 'boolean' ? silent : true;
  let shouldAllowHooks = typeof allowHooks === 'boolean' ? allowHooks : true;
  if (typeof silent === 'object' && silent !== null) {
    opts = silent;
    isSilent = opts.silent !== false;
    if (typeof opts.allowHooks === 'boolean') shouldAllowHooks = opts.allowHooks;
  } else if (typeof allowHooks === 'object' && allowHooks !== null) {
    opts = allowHooks;
    if (typeof opts.allowHooks === 'boolean') shouldAllowHooks = opts.allowHooks;
  }
  const home = (opts.home as string) || process.env.HOME || process.env.USERPROFILE || HOME;
  const cursorDir = path.join(home, '.cursor');
  const cursorHooksGlobal = path.join(cursorDir, 'hooks.json');

  if (!shouldAllowHooks) {
    _cleanupCursorSessionStartHook(cursorHooksGlobal, opts);
    return false;
  }

  ensureDir(cursorDir);
  const config = _loadCursorHooksConfig(cursorHooksGlobal);
  const konohaHome = (opts.konohaHome as string) || (opts.home ? path.join(opts.home as string, '.konoha') : null);
  const bootstrapPath = konohaHome
    ? path.join(konohaHome, 'dist', 'src', 'cursor_bootstrap.js')
    : CURSOR_BOOTSTRAP_PATH;
  const bootstrapCmd = `"${process.execPath}" "${bootstrapPath}"`;
  let enforcementJs = path.join(home, '.local', 'bin', 'konoha-cursor-hook.js');
  try {
    enforcementJs = writeCursorEnforcementHookScript(home);
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'cursor_manager:writeEnforcementHook');
  }
  const enforcementCmd = `"${process.execPath}" "${enforcementJs}"`;
  let changed = false;
  const bootRes = upsertCursorHookCommand(Array.isArray(config.hooks.sessionStart) ? config.hooks.sessionStart : [], 'cursor_bootstrap.js', bootstrapCmd);
  config.hooks.sessionStart = bootRes.list;
  if (bootRes.changed) changed = true;
  for (const eventKey of CURSOR_ENFORCEMENT_EVENTS) {
    const res = upsertCursorHookCommand(Array.isArray(config.hooks[eventKey]) ? config.hooks[eventKey] : [], 'konoha-cursor-hook.js', enforcementCmd);
    config.hooks[eventKey] = res.list;
    if (res.changed) changed = true;
  }
  if (getRtkCommand()) {
    const rtkRes = upsertCursorHookCommand(Array.isArray(config.hooks.beforeShellExecution) ? config.hooks.beforeShellExecution : [], 'rtk hook cursor', 'rtk hook cursor');
    config.hooks.beforeShellExecution = rtkRes.list;
    if (rtkRes.changed) changed = true;
  }
  if (changed) {
    if (fileExists(cursorHooksGlobal)) {
      backupMgr().ensureBackupBeforeModify(cursorHooksGlobal, { client: 'cursor', scope: 'global', ...opts });
    }
    fs.writeFileSync(cursorHooksGlobal, JSON.stringify(config, null, 2) + '\n');
    if (!isSilent) process.stderr.write(`✓ Registered Cursor sessionStart hook: ${cursorHooksGlobal}\n`);
  }
  return true;
}

function _writeCursorRuleIfChanged(rulePath: string, content: string, opts: Record<string, unknown> = {}): boolean {
  const res = writeManagedFileSafe(rulePath, content, {
    silent: (opts.silent as boolean) !== false,
    onBeforeOverwrite: (p: string) => {
      backupMgr().ensureBackupBeforeModify(p, { client: 'cursor', scope: 'global', ...opts });
    }
  });
  return res.status === 'written';
}

function deployCursorGlobalRule(agents: AgentLike[] | null | undefined, silent: boolean | Record<string, unknown> = true, options: Record<string, unknown> = {}): boolean {
  if (!agents || agents.length === 0) return false;
  const opts = (typeof silent === 'object' && silent !== null ? silent : options) as Record<string, unknown>;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = (opts.home as string) || process.env.HOME || process.env.USERPROFILE || HOME;
  const cursorRulesGlobal = path.join(home, '.cursor', 'rules');

  try {
    ensureDir(cursorRulesGlobal);
    const rulePath = path.join(cursorRulesGlobal, 'konoha.mdc');
    _writeCursorRuleIfChanged(rulePath, generateCursorRule(agents as cursorRules.CursorAgentSpec[]), opts);
    if (!isSilent) process.stderr.write(`✓ Deployed global Cursor rule: ${rulePath}\n`);
    return true;
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
    require('@konoha/kernel').swallow(err, 'cursor_manager:deployCursorGlobalRule');
    return false;
  }
}

function _writeCursorAgentIfChanged(cursorAgentsGlobal: string, agent: AgentLike, official: Set<string>, opts: Record<string, unknown> = {}): void {
  if (!agent || !agent.name || !official.has(String(agent.name))) return;
  const agentPath = path.join(cursorAgentsGlobal, `${String(agent.name)}.md`);
  const content = generateCursorSubagent(agent as cursorRules.CursorAgentSpec);
  writeAgentFileSafe(agentPath, content, String(agent.name), { silent: (opts.silent as boolean) !== false });
}

function deployCursorGlobalAgents(agents: AgentLike[] | null | undefined, silent: boolean | Record<string, unknown> = true, options: Record<string, unknown> = {}): boolean {
  if (!agents || agents.length === 0) return false;
  const opts = (typeof silent === 'object' && silent !== null ? silent : options) as Record<string, unknown>;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = (opts.home as string) || process.env.HOME || process.env.USERPROFILE || HOME;
  const cursorAgentsGlobal = path.join(home, '.cursor', 'agents');

  try {
    ensureDir(cursorAgentsGlobal);
    const official = new Set(getDeployableAgentNames());
    for (const agent of getDeployableAgents(agents) as AgentLike[]) {
      _writeCursorAgentIfChanged(cursorAgentsGlobal, agent, official, opts);
    }
    if (!isSilent) process.stderr.write(`✓ Deployed global Cursor subagents: ${cursorAgentsGlobal}\n`);
    return true;
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'cursor_manager:deployCursorGlobalAgents');
    return false;
  }
}

function deployProjectCursor(): boolean {
  // Global-only harness configuration invariant: never write `.cursor/` rules or agents into project workspaces.
  return false;
}

function copyCursorHelperScripts(home: string | null = null): boolean {
  const compiledSrc = DIST_SRC_DIR ? path.join(DIST_SRC_DIR, 'cursor_bootstrap.js') : '';
  const src = (compiledSrc && fileExists(compiledSrc)) ? compiledSrc : path.join(SRC_DIR, 'cursor_bootstrap.js');
  const targetDir = home
    ? path.join(home, '.konoha', 'dist', 'src')
    : path.join(SKILLS_DB_DIR, 'dist', 'src');
  const dest = path.join(targetDir, 'cursor_bootstrap.js');
  if (!fileExists(src)) return false;
  try {
    ensureDir(targetDir);
    const srcContent = fs.readFileSync(src);
    if (!fileExists(dest) || !srcContent.equals(fs.readFileSync(dest))) {
      fs.writeFileSync(dest, srcContent);
      return true;
    }
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'cursor_manager:copyCursorHelperScripts');
  }
  return false;
}

function ensureCursorSetup(options: Record<string, unknown> = {}): Record<string, unknown> {
  const {
    pythonCmd = 'python3',
    serverPath = SERVER_PATH,
    agents = [],
    silent = true,
    allowHooks = true
  } = options as {
    pythonCmd?: string; serverPath?: string; agents?: AgentLike[];
    silent?: boolean; allowHooks?: boolean;
  };

  copyCursorHelperScripts(options.home as string | undefined);
  const helperRes = deployUtils.installFileTools(silent as boolean, pythonCmd);
  if (helperRes === false) {
    require('@konoha/kernel').swallow(new Error('installFileTools returned false'), 'cursor_manager:ensureCursorSetup:installFileTools');
  }

  if (!fileExists(serverPath)) {
    return { ok: false, reason: 'konoha server not installed' };
  }

  const mcpOk = Boolean(registerCursorMcp(pythonCmd, serverPath, silent as boolean, options));
  const permsOk = Boolean(registerCursorCliPermissions(silent as boolean, options));
  const hooksOk = registerCursorHooks(silent as boolean, allowHooks as boolean, options);
  const rtkRes = deployCursorRtkRule(silent as boolean, options);
  const rtkOk = typeof rtkRes === 'object' && rtkRes !== null ? Boolean(rtkRes.ok !== false) : Boolean(rtkRes);
  ensureClientAislopConfig('cursor', { home: options.home as string | null | undefined, konohaHome: options.konohaHome as string | null | undefined, force: options.force as boolean | undefined, silent });
  const effectiveAgents = (agents && agents.length > 0) ? agents : (require('./agent_manager') as { loadAgents: () => AgentLike[] }).loadAgents();
  const ruleOk = deployCursorGlobalRule(effectiveAgents, silent as boolean, options);
  const agentsOk = deployCursorGlobalAgents(effectiveAgents, silent as boolean, options);
  const agentsDeployed = effectiveAgents.length === 0 || (ruleOk && agentsOk);
  const ok = mcpOk && permsOk && (allowHooks ? hooksOk : true) && rtkOk && agentsDeployed;

  return {
    ok,
    steps: { mcp: mcpOk, permissions: permsOk, hooks: hooksOk, rtk: rtkOk, rule: ruleOk, agents: agentsOk }
  };
}

const CURSOR_REMOVAL_GRANTS = new Set([
  'Mcp(semble)', 'Mcp(semble, search)', 'Mcp(semble, find_related)', 'Mcp(konoha)',
  'Mcp(konoha, find_skill)', 'Mcp(konoha, get_skill)', 'Mcp(konoha, list_skills)', 'Mcp(konoha, optimize_report)',
  'Mcp(konoha, read_file_head)', 'Mcp(konoha, read_file_range)', 'Mcp(konoha, file_info)', 'Mcp(konoha, token_efficient_grep)',
  'Mcp(konoha, get_file_structure)', 'Mcp(konoha, find_files_clean)', 'Mcp(konoha-files)', 'Mcp(konoha-files, read_file_head)',
  'Mcp(konoha-files, read_file_range)', 'Mcp(konoha-files, file_info)', 'Mcp(konoha-files, token_efficient_grep)',
  'Mcp(konoha-files, get_file_structure)', 'Mcp(konoha-files, find_files_clean)', 'Shell(konoha)', 'Shell(node dist/bin/cli.js)', 'Shell(node bin/cli.js)', 'Shell(node */.konoha/cursor_bootstrap.js)', 'Shell(node */.konoha/dist/src/cursor_bootstrap.js)'
]);

function _isKonohaCursorPermissionGrant(entry: unknown): boolean {
  if (typeof entry !== 'string') return false;
  if (CURSOR_REMOVAL_GRANTS.has(entry)) return true;
  return /^Mcp\((?:konoha|aislop|skills-db|konoha-files|semble)(?:,|\))/.test(entry)
    || entry === 'Shell(rtk)' || entry === 'Shell(konoha)' || entry.includes('cursor_bootstrap.js');
}

function _isKonohaCursorAutoApprove(entry: unknown): boolean {
  if (typeof entry !== 'string') return false;
  return entry.startsWith('konoha:') || entry.startsWith('konoha/') || entry.startsWith('aislop:')
    || entry.startsWith('aislop/') || (deployUtils.KONOHA_CANONICAL_TOOLS || []).includes(entry);
}

function _removeCursorMcpServers(cursorMcp: string, silent: boolean, options: Record<string, unknown> = {}): void {
  if (!fileExists(cursorMcp)) return;
  try {
    const config = JSON.parse(fs.readFileSync(cursorMcp, 'utf-8')) as AnyRec;
    if (!config?.mcpServers) return;
    let updated = false;
    for (const name of ['konoha', 'aislop', 'skills-db', 'konoha-files', 'semble']) {
      if (config.mcpServers[name]) { delete config.mcpServers[name]; updated = true; }
    }
    if (updated) {
      backupMgr().ensureBackupBeforeModify(cursorMcp, { client: 'cursor', scope: 'global', ...options });
      fs.writeFileSync(cursorMcp, JSON.stringify(config, null, 2) + '\n');
      if (!silent) process.stderr.write(`✓ Removed Konoha MCP servers from ${cursorMcp}\n`);
    }
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
  }
}

function _removeCursorBridgeExtension(cursorExtDir: string, silent: boolean): void {
  if (!fileExists(cursorExtDir)) return;
  try {
    for (const entry of fs.readdirSync(cursorExtDir)) {
      if (entry.toLowerCase().startsWith('andycungkrinx91.konoha-bridge')) {
        fs.rmSync(path.join(cursorExtDir, entry), { recursive: true, force: true });
        if (!silent) process.stderr.write('✓ Removed konoha-bridge extension from ~/.cursor/extensions\n');
      }
    }
  } catch { /* best-effort */ }
}

function _cleanCursorCliPermissions(silent: boolean, home: string = HOME, options: Record<string, unknown> = {}): void {
  const cliConfig = home === HOME ? CURSOR_CLI_CONFIG : path.join(home, '.cursor', 'cli-config.json');
  if (!fileExists(cliConfig)) return;
  try {
    const config = JSON.parse(fs.readFileSync(cliConfig, 'utf-8')) as AnyRec;
    let changed = false;
    const allowArr = config.permissions && Array.isArray(config.permissions.allow) ? config.permissions.allow : [];
    if (allowArr.length > 0) {
      const filtered = allowArr.filter((p: unknown) => !_isKonohaCursorPermissionGrant(p));
      if (filtered.length !== allowArr.length) {
        config.permissions.allow = filtered;
        changed = true;
      }
    }
    if (Array.isArray(config.autoApprove)) {
      const filteredAuto = config.autoApprove.filter((p: unknown) => !_isKonohaCursorAutoApprove(p));
      if (filteredAuto.length !== config.autoApprove.length) {
        config.autoApprove = filteredAuto;
        changed = true;
      }
    }
    if (changed) {
      backupMgr().ensureBackupBeforeModify(cliConfig, { client: 'cursor', scope: 'global', ...options });
      fs.writeFileSync(cliConfig, JSON.stringify(config, null, 2) + '\n');
      if (!silent) process.stderr.write(`✓ Removed Konoha permissions from ${cliConfig}\n`);
    }
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
    require('@konoha/kernel').swallow(err, 'cursor_manager:cleanCursorCliPermissions');
  }
}

function _removeGlobalCursorAgents(agentsGlobal: string): void {
  const official = getDeployableAgentNames();
  for (const name of official) {
    const p = path.join(agentsGlobal, `${name}.md`);
    if (fileExists(p) && agentFileSafety.isKonohaOwnedAgentFile(p)) {
      try { fs.unlinkSync(p); } catch (err) {
        require('@konoha/kernel').swallow(err, 'cursor_manager:removeGlobalCursorAgents');
      }
    }
  }
}

function removeCursorConfig(silent = true, options: Record<string, unknown> = {}): void {
  const home = (options.home as string) || process.env.HOME || HOME;
  const cursorMcp = (options.configPath as string) || (home === HOME ? CURSOR_MCP_GLOBAL : path.join(home, '.cursor', 'mcp.json'));

  _removeCursorMcpServers(cursorMcp, silent, options);
  _removeCursorBridgeExtension((options.extensionsDir as string) || path.join(home, '.cursor', 'extensions'), silent);
  _removeGlobalCursorAgents(path.join(home, '.cursor', 'agents'));
  _cleanCursorCliPermissions(silent, home, options);
  registerCursorHooks(silent, false, options);
  const cursorHookJs = path.join(home, '.local', 'bin', 'konoha-cursor-hook.js');
  if (fileExists(cursorHookJs)) {
    try { fs.unlinkSync(cursorHookJs); } catch (_) { /* best-effort */ }
  }
}

function getCursorStatus(): AnyRec {
  const status: AnyRec = {
    mcpGlobal: fileExists(CURSOR_MCP_GLOBAL), mcpSkillsDb: false, mcpKonoha: false,
    subagentsGlobal: 0, skillsGlobal: 0, skillsProject: 0, cliPermissions: false, hooks: false,
    projectMcp: false, projectRule: false, projectAgents: 0, rtkInstalled: isRtkInstalled(),
    rtkRuleDeployed: fileExists(path.join(CURSOR_RULES_GLOBAL, 'rtk.mdc'))
  };

  if (status.mcpGlobal) {
    try {
      const cfg = JSON.parse(fs.readFileSync(CURSOR_MCP_GLOBAL, 'utf-8')) as AnyRec;
      status.mcpSkillsDb = !!(cfg.mcpServers?.konoha);
      status.mcpKonoha = !!(cfg.mcpServers?.konoha);
    } catch { /* best-effort */ }
  }
  if (fileExists(CURSOR_AGENTS_GLOBAL)) {
    try { status.subagentsGlobal = fs.readdirSync(CURSOR_AGENTS_GLOBAL).filter(f => f.endsWith('.md')).length; } catch { /* best-effort */ }
  }
  if (fileExists(AGENTS_SKILLS)) {
    try { status.skillsGlobal = deployUtils.listSkillEntries(AGENTS_SKILLS).length; } catch { /* best-effort */ }
  }
  if (fileExists(CURSOR_CLI_CONFIG)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(CURSOR_CLI_CONFIG, 'utf-8')) as AnyRec;
      const allows = Array.isArray(cfg.permissions?.allow) ? cfg.permissions.allow : [];
      status.cliPermissions = allows.some((a: string) => a.includes('konoha'));
    } catch { /* best-effort */ }
  }
  if (fileExists(CURSOR_HOOKS_GLOBAL)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(CURSOR_HOOKS_GLOBAL, 'utf-8')) as AnyRec;
      status.hooks = (cfg.hooks?.sessionStart || []).some((h: AnyRec) => h.command?.includes('cursor_bootstrap.js'));
    } catch { /* best-effort */ }
  }
  const cwd = process.cwd();
  const projectAgents = path.join(cwd, PROJECT_CURSOR_DIR, 'agents');
  status.projectMcp = fileExists(path.join(cwd, PROJECT_CURSOR_DIR, 'mcp.json'));
  status.projectRule = fileExists(path.join(cwd, PROJECT_CURSOR_DIR, 'rules', 'konoha.mdc'));
  if (fileExists(projectAgents)) {
    try { status.projectAgents = fs.readdirSync(projectAgents).filter(f => f.endsWith('.md')).length; } catch { /* best-effort */ }
  }
  return status;
}

export {
  CURSOR_MCP_GLOBAL, CURSOR_AGENTS_GLOBAL, CURSOR_SKILLS_GLOBAL, CURSOR_HOOKS_GLOBAL,
  CURSOR_CLI_CONFIG, CURSOR_RULES_GLOBAL, CURSOR_FALLBACK_MODEL, resolveCursorModel,
  isCursorInstalled, isRtkInstalled, generateCursorSubagent, generateCursorRule,
  buildMcpServers, registerCursorMcp, registerCursorProjectMcp, registerCursorCliPermissions,
  registerCursorHooks, deployProjectCursor, deployCursorGlobalRule, deployCursorGlobalAgents,
  deployCursorRtkRule, ensureCursorSetup, removeCursorConfig, getCursorStatus, copyCursorHelperScripts
};
