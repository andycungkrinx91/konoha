'use strict';

import fs = require('fs');
import path = require('path');
import aislopConfig = require('@konoha/kernel');
import common = require('./mcp_clients/common');
import configAccess = require('@konoha/kernel');
import platformUtils = require('@konoha/kernel');
import agentContract = require('./agent_contract');
import agentManager = require('./agent_manager');
import agentFileSafety = require('@konoha/domain');
import { GENIN_BLOCKED_TOOLS, ADVISOR_EXTRA_BLOCKED_TOOLS } from './mcp/genin_guard';
import { buildOpenCodePluginSource } from './opencode_plugin_template';

const { ensureClientAislopConfig, buildClientAislopEnv } = aislopConfig;
const { resolveAislopMcpBinary } = common;

interface PathsLib {
  HOME: string; OPENCODE_DIR: string; OPENCODE_CONFIG: string; OPENCODE_LEGACY_DIR: string;
  FILE_TOOLS_MCP_PATH: string; SKILLS_DB_DIR: string; SERVER_PATH: string;
}
const { HOME, OPENCODE_DIR, OPENCODE_CONFIG, OPENCODE_LEGACY_DIR, FILE_TOOLS_MCP_PATH, SKILLS_DB_DIR, SERVER_PATH } = configAccess.loadBinLib<PathsLib>('paths');
const { fileExists, ensureDir, isCommandAvailable, fileExistsCached, getRtkCommand, isRtkInstalled, spawnCommandSync } = platformUtils;
const { buildMainAgentContract } = agentContract;
const { loadAgents, generateAgentsMd } = agentManager;
const { writeManagedFileSafe, snapshotNonKonohaRuleFiles, restoreNonKonohaRuleFiles } = agentFileSafety;

interface OpenCodeOptions {
  configPath?: string; home?: string; konohaHome?: string;
  silent?: boolean; force?: boolean; strict?: boolean; [key: string]: unknown;
}
interface OpenCodeAgentLike { name?: string; instructions?: string; skills?: string[]; [key: string]: unknown; }
interface OpenCodePermission { [key: string]: string; }

/**
 * Auto-install oh-my-opencode-slim if available and not yet installed.
 */
function installOhMyOpenCodeSlim(silent = true): { ok: boolean; reason: string } {
  // Check if oh-my-opencode-slim is available
  const hasSlim = isCommandAvailable('oh-my-opencode-slim');
  if (hasSlim) {
    if (!silent) {
      process.stderr.write('  ✓ oh-my-opencode-slim is available, using existing installation\n');
    }
    return { ok: true, reason: 'already-installed' };
  }

  if (!silent) {
    process.stderr.write('  ⚠ oh-my-opencode-slim is not installed; continuing without optional integration\n');
  }
  return { ok: false, reason: 'not-available' };
}

// OpenCode Detection

function isOpenCodeInstalled(): boolean {
  return (
    isCommandAvailable('opencode') ||
    fileExistsCached(OPENCODE_DIR) ||
    fileExistsCached(OPENCODE_CONFIG) ||
    fileExistsCached(OPENCODE_LEGACY_DIR)
  );
}

// isRtkInstalled is imported from platform_utils

// Config Helpers

function getOpenCodeConfigPath(options: OpenCodeOptions = {}): string {
  if (options.configPath) return options.configPath;
  if (options.home) return path.join(options.home, '.config', 'opencode', 'opencode.json');
  return OPENCODE_CONFIG;
}

function readOpenCodeConfig(options: OpenCodeOptions = {}): Record<string, any> {
  const configPath = getOpenCodeConfigPath(options);
  if (!fileExists(configPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (options.strict) {
        throw new Error(`Invalid OpenCode JSON root (expected object): ${configPath}`);
      }
      return {};
    }
    return parsed;
  } catch (err) {
    if (options.strict) throw err;
    return {};
  }
}

function _copyOpenCodeBakSafe(configPath: string, bakPath: string): void {
  if (fileExists(bakPath)) return;
  try {
    fs.copyFileSync(configPath, bakPath);
  } catch (_) { /* intentional best-effort backup */ }
}

interface BackupMgr {
  ensureBackupBeforeModify: (filePath: string, options?: Record<string, unknown>) => unknown;
  recordOwnership: (filePath: string, metadata: Record<string, unknown>, options?: Record<string, unknown>) => unknown;
}

function backupMgr(): BackupMgr {
  return require('@konoha/kernel') as BackupMgr;
}

function writeOpenCodeConfig(config: Record<string, any>, options: OpenCodeOptions = {}): void {
  const configPath = getOpenCodeConfigPath(options);
  ensureDir(path.dirname(configPath));
  const mgr = backupMgr();
  if (fileExists(configPath)) {
    mgr.ensureBackupBeforeModify(configPath, { client: 'opencode', scope: 'global', ...options });
    _copyOpenCodeBakSafe(configPath, `${configPath}.bak`);
  }
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  try {
    mgr.recordOwnership(configPath, {
      client: 'opencode',
      scope: 'global',
      format: 'json',
      ownedKeys: ['mcp.konoha', 'mcp.aislop', 'agent.konoha-workflow', 'agent.build.tools', 'agent.plan.tools'],
      ownedArrayItems: { instructions: ['AGENTS.md', 'rules/konoha.md', 'rules/rtk.md'] }
    }, options);
  } catch (_) { /* best-effort */ }
}

function _configureKonohaMcpServer(config: Record<string, any>, pythonCmd: string, serverPath: string): void {
  const runtimeLauncher = path.join(SKILLS_DB_DIR, 'dist', 'src', 'file_tools_launcher.js');
  const launcherJs = fileExists(runtimeLauncher)
    ? runtimeLauncher
    : (fileExists(FILE_TOOLS_MCP_PATH) ? FILE_TOOLS_MCP_PATH : (serverPath || SERVER_PATH));

  const isJsLauncher = launcherJs.endsWith('.js');
  config.mcp['konoha'] = {
    type: 'local',
    command: isJsLauncher
      ? [process.execPath || 'node', launcherJs]
      : [pythonCmd || 'python3', launcherJs],
    environment: {
      ACTIVE_CLIENT: 'opencode',
      OPENCODE_CLIENT: '1',
      KONOHA_CLIENT: 'opencode',
      KONOHA_MCP_PROFILE: 'core',
      KONOHA_SEMANTIC_SEARCH: '1'
    },
    enabled: true
  };
}

function _configureAislopMcpServer(config: Record<string, any>, options: OpenCodeOptions = {}): void {
  const { command, args } = resolveAislopMcpBinary();
  config.mcp['aislop'] = {
    type: 'local',
    command: [command, ...args],
    environment: {
      ACTIVE_CLIENT: 'opencode',
      OPENCODE_CLIENT: '1',
      KONOHA_CLIENT: 'opencode',
      ...buildClientAislopEnv('opencode', options)
    },
    enabled: true
  };
}

const DEFAULT_OPENCODE_PERMISSIONS: Record<string, string> = {
  read: 'allow', edit: 'allow', glob: 'allow', grep: 'allow',
  list: 'allow', bash: 'allow', task: 'allow', todowrite: 'allow',
  question: 'allow', webfetch: 'allow', websearch: 'allow',
  lsp: 'allow', skill: 'allow', mcp: 'allow'
};

function _applyDefaultOpenCodePermissions(permissionObj: unknown): Record<string, string> {
  const perm = permissionObj && typeof permissionObj === 'object' && !Array.isArray(permissionObj)
    ? permissionObj as Record<string, string>
    : {};
  for (const [k, v] of Object.entries(DEFAULT_OPENCODE_PERMISSIONS)) {
    if (perm[k] === undefined) perm[k] = v;
  }
  return perm;
}

function _configureOpenCodePermissions(config: Record<string, any>): void {
  config.permission = _applyDefaultOpenCodePermissions(config.permission);
}

function _buildOpenCodeAgentPermission(agent: OpenCodeAgentLike | null = null): OpenCodePermission {
  const { isReadOnlyAgent, isRouterAgent } = agentFileSafety;
  const readOnly = isReadOnlyAgent(agent);
  const router = isRouterAgent(agent);
  const allowTask = !readOnly && (!agent || router);
  // OpenCode gates tools through `permission` categories.
  // Read-only agents (genin) explicitly deny edit, bash, todowrite, and nested task delegation.
  const permission: OpenCodePermission = {
    read: 'allow',
    edit: readOnly ? 'deny' : 'allow',
    glob: 'allow',
    grep: 'allow',
    list: 'allow',
    bash: readOnly ? 'deny' : 'allow',
    task: allowTask ? 'allow' : 'deny',
    external_directory: 'allow',
    todowrite: readOnly ? 'deny' : 'allow',
    question: 'allow',
    webfetch: 'allow',
    websearch: 'allow',
    lsp: 'allow',
    skill: 'allow',
    mcp: 'allow'
  };
  common.assertNoWildcardGrants(Object.values(permission), 'opencode agent permission');
  const toolGrants = common.buildSubagentToolGrants('opencode', agent);
  common.assertNoWildcardGrants(toolGrants, 'opencode subagent tools');
  return permission;
}

const KONOHA_WORKFLOW_AGENT = 'konoha-workflow';
const KONOHA_LAZY_PRIMARY_AGENTS = ['build', 'plan'];

function _configureKonohaLazyToolSurface(config: Record<string, any>): void {
  if (!config.agent || typeof config.agent !== 'object') config.agent = {};
  const agents = config.agent as Record<string, any>;
  const existingWorkflow = agents[KONOHA_WORKFLOW_AGENT] && typeof agents[KONOHA_WORKFLOW_AGENT] === 'object'
    ? agents[KONOHA_WORKFLOW_AGENT]
    : {};
  const existingWorkflowPerm = existingWorkflow.permission && typeof existingWorkflow.permission === 'object' ? existingWorkflow.permission : {};
  agents[KONOHA_WORKFLOW_AGENT] = {
    ...existingWorkflow,
    description: 'Konoha workflow agent: full Konoha MCP surface, used only by the /konoha command.',
    mode: 'primary',
    prompt: existingWorkflow.prompt || 'Run the Konoha multi-agent workflow for the request. Call konoha.sannin first and stop at HITL gates.',
    permission: { ..._buildOpenCodeAgentPermission(null), ...existingWorkflowPerm, task: 'allow', external_directory: 'allow' },
    tools: { ...existingWorkflow.tools, 'konoha_*': true }
  };
  for (const name of KONOHA_LAZY_PRIMARY_AGENTS) {
    const existing = agents[name] && typeof agents[name] === 'object' ? agents[name] : {};
    const existingPerm = existing.permission && typeof existing.permission === 'object' ? existing.permission : {};
    agents[name] = {
      ...existing,
      permission: { ..._buildOpenCodeAgentPermission(null), ...existingPerm, task: 'allow', external_directory: 'allow' },
      tools: { ...existing.tools, 'konoha_*': false, 'aislop_*': false }
    };
  }
}

const READONLY_DENIED_AISLOP_TOOLS = Object.freeze(['aislop_fix', 'aislop_baseline']);

function _buildOpenCodeAgentTools(agent: OpenCodeAgentLike | null = null): Record<string, boolean> | undefined {
  const { isReadOnlyAgent } = agentFileSafety;
  if (!isReadOnlyAgent(agent)) return undefined;
  const tools: Record<string, boolean> = {};
  for (const tool of GENIN_BLOCKED_TOOLS) {
    tools[`konoha_${tool}`] = false;
  }
  const normName = String(agent?.name || '').trim().toLowerCase().replace(/^@/, '').replace(/_/g, '-');
  if (normName === 'advisor') {
    for (const tool of ADVISOR_EXTRA_BLOCKED_TOOLS) {
      if (tool.startsWith('aislop_')) continue;
      tools[`konoha_${tool}`] = false;
    }
  }
  for (const tool of READONLY_DENIED_AISLOP_TOOLS) {
    tools[tool] = false;
    tools[`aislop_${tool}`] = false;
  }
  return tools;
}

function _registerNinjaAgents(config: Record<string, any>): void {
  const { getRoleDescription } = agentFileSafety;
  const { getDeployableAgents } = require('@konoha/kernel') as typeof import('@konoha/kernel');

  try {
    const agents = getDeployableAgents(loadAgents()) as OpenCodeAgentLike[];
    const agentMap = (config.agent && typeof config.agent === 'object') ? config.agent : {};

    for (const agent of agents) {
      if (!agent?.name || agent.name.startsWith('mcp_') || agent.name.startsWith('cli-test-')) continue;
      const desc = getRoleDescription(agent);
      const readOnlyTools = _buildOpenCodeAgentTools(agent);
      agentMap[agent.name] = {
        description: desc,
        prompt: agent.instructions || `Execute ${agent.name} workflow using konoha MCP tools.`,
        mode: 'subagent',
        permission: _buildOpenCodeAgentPermission(agent),
        ...(readOnlyTools ? { tools: readOnlyTools } : {})
      };
    }
    config.agent = agentMap;
    const konohaInstructions = ['AGENTS.md', 'rules/konoha.md', 'rules/rtk.md'];
    const existingInstructions = Array.isArray(config.instructions) ? config.instructions : [];
    config.instructions = [...new Set([...konohaInstructions, ...existingInstructions])];
  } catch { /* intentional best-effort fallback */ }
}

function _loadOpenCodeSettingsSafe(sPath: string, options: OpenCodeOptions): Record<string, any> | null {
  if (!fileExists(sPath)) return {};
  const mgr = backupMgr();
  mgr.ensureBackupBeforeModify(sPath, { client: 'opencode', scope: 'global', ...options });
  try {
    return JSON.parse(fs.readFileSync(sPath, 'utf-8')) || {};
  } catch (err) {
    if (!options.silent) console.warn(`Invalid JSON in ${sPath}: ${(err as Error).message}`);
    return null;
  }
}

function _syncSingleSettingsFile(sPath: string, options: OpenCodeOptions = {}): void {
  try {
    ensureDir(path.dirname(sPath));
    const sObj = _loadOpenCodeSettingsSafe(sPath, options);
    if (!sObj) return;

    const konohaInstructions = ['AGENTS.md', 'rules/konoha.md', 'rules/rtk.md'];
    const existingInstructions = Array.isArray(sObj.instructions) ? sObj.instructions : [];
    sObj.instructions = [...new Set([...existingInstructions, ...konohaInstructions])];
    sObj.permission = _applyDefaultOpenCodePermissions(sObj.permission);
    fs.writeFileSync(sPath, JSON.stringify(sObj, null, 2) + '\n');
  } catch (err) {
    if (err && /backup/i.test((err as Error).message)) throw err;
  }
}

function _syncOpenCodeSettingsFiles(options: OpenCodeOptions = {}): void {
  const home = options.home || HOME;
  const openCodeDir = options.home ? path.join(home, '.config', 'opencode') : OPENCODE_DIR;
  const legacyDir = options.home ? path.join(home, '.opencode') : OPENCODE_LEGACY_DIR;
  const openCodeSettingsPaths = [
    path.join(openCodeDir, 'settings.json'),
    path.join(legacyDir, 'settings.json')
  ];
  for (const sPath of openCodeSettingsPaths) {
    _syncSingleSettingsFile(sPath, options);
  }
}

// MCP Server Registration

function registerOpenCodeMcp(pythonCmd: string, serverPath: string, silent: boolean | OpenCodeOptions = true, options: OpenCodeOptions = {}): { ok: boolean; reason?: string } {
  if (typeof silent === 'object' && silent !== null) {
    options = silent;
    silent = options.silent !== false;
  }
  let config: Record<string, any>;
  try {
    config = readOpenCodeConfig({ ...options, strict: true });
  } catch (error) {
    if (!silent) console.warn(`Invalid OpenCode JSON; leaving it unchanged: ${(error as Error).message}`);
    return { ok: false, reason: 'invalid-config' };
  }

  if (!config.mcp) config.mcp = {};

  _configureKonohaMcpServer(config, pythonCmd, serverPath);
  delete config.mcp['semble'];
  _configureAislopMcpServer(config, options);
  _configureOpenCodePermissions(config);
  _registerNinjaAgents(config);
  _configureKonohaLazyToolSurface(config);

  writeOpenCodeConfig(config, options);
  if (!options.configPath) {
    _syncOpenCodeSettingsFiles(options);
  }

  if (!silent) {
    process.stderr.write('  ✓ OpenCode MCP servers configured (konoha, aislop)\n');
  }

  return { ok: true };
}

function generateOpenCodeSubagentMd(agent: OpenCodeAgentLike): string {
  const { AGENT_OWNERSHIP_MARKER, getRoleDescription, isReadOnlyAgent } = agentFileSafety;
  const { buildSubagentContract } = agentContract as { buildSubagentContract: (client: string) => string };
  const desc = getRoleDescription(agent).replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim();
  const perm = _buildOpenCodeAgentPermission(agent);
  const permLines = Object.entries(perm).map(([k, v]) => `  ${k}: ${v}`);
  const readOnlyTools = _buildOpenCodeAgentTools(agent);
  const toolLines = readOnlyTools
    ? ['tools:', ...Object.entries(readOnlyTools).map(([k, v]) => `  ${k}: ${v}`)]
    : [];

  let instructions = String(agent.instructions || '').trim();
  if (instructions && !instructions.endsWith('.')) instructions += '.';
  if (Array.isArray(agent.skills) && agent.skills.length > 0) {
    const skillList = agent.skills.map((s) => `"${s}"`).join(', ');
    instructions = `MANDATORY FIRST ACTION before writing code: Call konoha.use_skills({ skills: [${skillList}] }) or konoha.get_skill to load your assigned domain guidelines into context. ${instructions}`;
  }
  const readOnlyNote = isReadOnlyAgent(agent)
    ? '\nRead-only enforcement: Never modify files or execute mutating commands.'
    : '';

  const frontmatter = [
    '---',
    `description: "${desc}"`,
    'mode: subagent',
    AGENT_OWNERSHIP_MARKER,
    'permission:',
    ...permLines,
    ...toolLines,
    '---',
    ''
  ];

  return frontmatter.join('\n') + instructions + readOnlyNote + `\n\n${buildSubagentContract('opencode')}\n`;
}

function _writeOpenCodeAgentsDir(aDir: string, agents: OpenCodeAgentLike[], options: OpenCodeOptions = {}): string[] {
  const conflicts: string[] = [];
  try {
    const { writeAgentFileSafe } = agentFileSafety;
    const { getDeployableAgents } = require('@konoha/kernel') as typeof import('@konoha/kernel');
    ensureDir(aDir);
    for (const agent of getDeployableAgents(agents) as OpenCodeAgentLike[]) {
      if (!agent || !agent.name || agent.name.startsWith('mcp_') || agent.name.startsWith('cli-test-')) continue;
      const subagentMd = generateOpenCodeSubagentMd(agent);
      const res = writeAgentFileSafe(
        path.join(aDir, `${agent.name}.md`),
        subagentMd,
        agent.name,
        { ...options, silent: true }
      );
      if (res && res.status === 'conflict') conflicts.push(res.proposed as string);
    }
  } catch { /* intentional best-effort fallback */ }
  return conflicts;
}

function deployOpenCodeRules(silent: boolean | OpenCodeOptions = true, options: OpenCodeOptions = {}): { ok: boolean } {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = opts.home || HOME;
  const openCodeDir = opts.home ? path.join(home, '.config', 'opencode') : OPENCODE_DIR;
  const legacyDir = opts.home ? path.join(home, '.opencode') : OPENCODE_LEGACY_DIR;

  let agents: OpenCodeAgentLike[] = [];
  try {
    agents = loadAgents() as OpenCodeAgentLike[];
  } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }

  const fullInstructions = generateAgentsMd(agents as Parameters<typeof generateAgentsMd>[0]);

  const targets = [
    path.join(openCodeDir, 'AGENTS.md'),
    path.join(legacyDir, 'AGENTS.md')
  ];

  let deployed = 0;
  for (const dest of targets) {
    try {
      ensureDir(path.dirname(dest));
      const agentMgr = agentManager;
      const finalDest = agentMgr.injectManagedConfig(dest, fullInstructions, 'KONOHA', { client: 'opencode', scope: 'global', ...opts });
      fs.writeFileSync(dest, finalDest, 'utf-8');
      deployed++;
    } catch (err) {
      if (err && /backup/i.test((err as Error).message)) throw err;
    }
  }

  // Deploy rules/konoha.md without overwriting user-authored rules
  const ruleTargets = [
    path.join(openCodeDir, 'rules', 'konoha.md'),
    path.join(legacyDir, 'rules', 'konoha.md')
  ];
  const ruleContent = buildMainAgentContract('opencode') + '\n';
  for (const rDest of ruleTargets) {
    try {
      writeManagedFileSafe(rDest, ruleContent, { silent: isSilent });
    } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
  }

  const agentDirs = [
    path.join(openCodeDir, 'agents'),
    path.join(legacyDir, 'agents')
  ];
  const conflicts: string[] = [];
  for (const aDir of agentDirs) {
    conflicts.push(..._writeOpenCodeAgentsDir(aDir, agents, { silent: isSilent }));
  }
  if (conflicts.length > 0 && !isSilent) {
    process.stderr.write(
      `! Kept ${conflicts.length} existing agent file(s); Konoha's versions written to *.konoha-proposed (e.g. ${conflicts[0]})\n`
    );
  }

  if (!isSilent && deployed > 0) process.stderr.write('  ✓ Deployed Konoha instructions & agents to OpenCode\n');
  return { ok: deployed > 0 };
}

function _runBestEffortOpenCodeRtkInit(rtkCmd: string | null | undefined, isSilent: boolean): void {
  if (!rtkCmd) return;
  try {
    spawnCommandSync(rtkCmd, ['init', '-g', '--opencode', '--auto-patch', '--trust-filters'], {
      encoding: 'utf-8',
      timeout: 10000,
      stdio: isSilent ? 'ignore' : 'inherit',
      windowsHide: true
    });
  } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
}

function _resolveOpenCodeRtkSource(): string | null {
  const { resolveRtkRuleTemplate } = common;
  const primary = resolveRtkRuleTemplate();
  if (primary && fileExists(primary)) return primary;
  const fallback = path.join((require('os') as typeof import('os')).homedir(), '.claude', 'rules', 'rtk.md');
  return fileExists(fallback) ? fallback : null;
}

function _writeRtkRuleTargets(targets: string[], content: string, isSilent: boolean): number {
  let deployed = 0;
  for (const dest of targets) {
    try {
      writeManagedFileSafe(dest, content, { silent: isSilent });
      deployed++;
    } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
  }
  return deployed;
}

function deployOpenCodeRtkRule(silent: boolean | OpenCodeOptions = true, options: OpenCodeOptions = {}): { ok: boolean; reason?: string } {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = opts.home || process.env.HOME || process.env.USERPROFILE;
  const openCodeDir = opts.home ? path.join(opts.home, '.config', 'opencode') : (home && home !== HOME ? path.join(home, '.config', 'opencode') : OPENCODE_DIR);
  const legacyDir = opts.home ? path.join(opts.home, '.opencode') : (home && home !== HOME ? path.join(home, '.opencode') : OPENCODE_LEGACY_DIR);
  const targets = [
    path.join(openCodeDir, 'rules', 'rtk.md'),
    path.join(legacyDir, 'rules', 'rtk.md')
  ];
  const protectedSnaps = snapshotNonKonohaRuleFiles(targets);

  // The rule template is static; `rtk init` only enriches it and stays best-effort.
  _runBestEffortOpenCodeRtkInit(getRtkCommand(), isSilent);
  restoreNonKonohaRuleFiles(protectedSnaps);

  const src = _resolveOpenCodeRtkSource();
  if (!src) {
    return { ok: false, reason: 'rtk-rule-template-missing' };
  }

  let deployed = 0;
  try {
    deployed = _writeRtkRuleTargets(targets, fs.readFileSync(src, 'utf8'), isSilent);
  } catch { /* intentional best-effort fallback */ }

  if (!isSilent && deployed > 0) process.stderr.write('  ✓ Deployed RTK rule to OpenCode\n');
  return { ok: deployed > 0 };
}

function deployOpenCodePlugin(silent: boolean | OpenCodeOptions = true, options: OpenCodeOptions = {}): { ok: boolean; path?: string } {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = opts.home || process.env.HOME || process.env.USERPROFILE;
  const openCodeDir = opts.home ? path.join(opts.home, '.config', 'opencode') : (home && home !== HOME ? path.join(home, '.config', 'opencode') : OPENCODE_DIR);
  const pluginPath = path.join(openCodeDir, 'plugins', 'konoha.ts');
  try {
    ensureDir(path.dirname(pluginPath));
    fs.writeFileSync(pluginPath, buildOpenCodePluginSource(), 'utf8');
    if (!isSilent) process.stderr.write(`  ✓ Deployed Konoha enforcement plugin to OpenCode: ${pluginPath}\n`);
    return { ok: true, path: pluginPath };
  } catch (err) {
    if (!isSilent) console.warn(`⚠ Failed to deploy OpenCode plugin: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false };
  }
}

// Status Checking

function getOpenCodeStatus(): Record<string, unknown> {
  const status: Record<string, unknown> = {
    installed: isOpenCodeInstalled(),
    configExists: fileExists(OPENCODE_CONFIG),
    configPath: getOpenCodeConfigPath(),
    mcpKonoha: false,
    rtkRuleDeployed: fileExists(path.join(OPENCODE_DIR, 'rules', 'rtk.md'))
  };

  if (status.configExists) {
    try {
      const config = readOpenCodeConfig();
      status.mcpKonoha = !!(config.mcp && config.mcp['konoha']);
      status.mcpAislop = !!(config.mcp && config.mcp['aislop']);
    } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
  }

  return status;
}

// Cleanup

function removeOpenCodeConfig(silent: boolean | OpenCodeOptions = true, options: OpenCodeOptions = {}): void {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const configPath = getOpenCodeConfigPath(opts);
  if (!fileExists(configPath)) {
    return;
  }

  try {
    const config = readOpenCodeConfig({ ...opts, strict: true });

    // Remove MCP servers
    if (config.mcp) {
      delete config.mcp['konoha'];
      delete config.mcp['semble'];
      delete config.mcp['aislop'];
    }

    // OpenCode has no RTK hook integration — nothing to remove there
    const openCodeDir = opts.home ? path.join(opts.home, '.config', 'opencode') : OPENCODE_DIR;
    const pluginFile = path.join(openCodeDir, 'plugins', 'konoha.ts');
    if (fileExists(pluginFile)) fs.unlinkSync(pluginFile);

    writeOpenCodeConfig(config, opts);

    if (!isSilent) {
      process.stderr.write('  ✓ Removed Konoha config from OpenCode\n');
    }
  } catch (err) {
    if (!isSilent) console.warn(`  ⚠ Could not remove OpenCode config (leaving unchanged): ${err instanceof Error ? err.message : String(err)}`);
  }
}

// Main Setup Function

function ensureOpenCodeSetup(options: OpenCodeOptions = {}): Record<string, unknown> {
  const {
    pythonCmd = 'python3',
    serverPath = SERVER_PATH,
    silent = true,
    force = false,
    skipDetection = false
  } = options as { pythonCmd?: string; serverPath?: string; silent?: boolean; force?: boolean; skipDetection?: boolean };

  // Skip if OpenCode is not installed
  if (!force && !skipDetection && !isOpenCodeInstalled()) {
    return { ok: false, reason: 'opencode-not-installed' };
  }

  // Install oh-my-opencode-slim if available
  installOhMyOpenCodeSlim(silent);

  // Install file tools
  const deployUtils = require('./deploy_utils') as { installFileTools: (silent?: boolean) => unknown };
  deployUtils.installFileTools(silent);

  if (!fileExists(serverPath)) {
    return { ok: false, reason: 'konoha-server-not-installed' };
  }

  // Register MCP servers
  const mcpResult = registerOpenCodeMcp(pythonCmd, serverPath, silent, options);
  if (!mcpResult.ok) {
    return { ok: false, reason: mcpResult.reason || 'opencode-mcp-registration-failed' };
  }

  // Deploy the shared contract and RTK rule (OpenCode has no RTK hook).
  const contractRule = deployOpenCodeRules(silent, options);
  const rtkRule = deployOpenCodeRtkRule(silent, options);
  const plugin = deployOpenCodePlugin(silent, options);
  ensureClientAislopConfig('opencode', { home: options.home, konohaHome: options.konohaHome, force, silent });

  return { ok: true, contractRule, rtkRule, plugin };
}

export {
  isOpenCodeInstalled, isRtkInstalled, getOpenCodeStatus, registerOpenCodeMcp,
  ensureOpenCodeSetup, removeOpenCodeConfig, deployOpenCodeRules,
  deployOpenCodeRtkRule, deployOpenCodePlugin, generateOpenCodeSubagentMd
};
