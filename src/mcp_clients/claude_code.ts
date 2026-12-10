'use strict';

import fs = require('node:fs');
import path = require('node:path');
import canonicalAgents = require('@konoha/kernel');
import aislopConfig = require('@konoha/kernel');
import deployUtils = require('../deploy_utils');
import swallowedError = require('@konoha/kernel');
import platformUtils = require('@konoha/kernel');
import agentFileSafety = require('@konoha/domain');
import common = require('./common');
import claudeCodeHooks = require('./claude_code_hooks');
import claudeAgentFiles = require('./claude_agent_files');

export interface ClaudeCodeOptions {
  home?: string;
  konohaHome?: string | null;
  configPath?: string;
  settingsPath?: string;
  rulesPath?: string;
  agentsDir?: string;
  pythonCmd?: string;
  serverPath?: string;
  ruleContent?: string | null;
  silent?: boolean;
  agents?: claudeAgentFiles.ClaudeAgentInput[];
  force?: boolean;
  skipDetection?: boolean;
  scope?: string;
  [key: string]: unknown;
}

interface ClaudeCodeStatus {
  installed: boolean;
  globalConfig: boolean;
  mcpKonoha: boolean;
  mcpAislop?: boolean;
  mcpSkillsDb: boolean;
  permissionsAllowed: boolean;
  agentsCount: number;
  rtkInstalled: boolean;
  rtkRuleDeployed: boolean;
}

interface AgentManagerLike {
  loadAgents: () => claudeAgentFiles.ClaudeAgentInput[];
  generateClaudeCodeMd: (agents: claudeAgentFiles.ClaudeAgentInput[]) => string;
  parseYaml: (raw: string) => Record<string, unknown>;
}

const {
  fileExists,
  ensureDir,
  isRtkInstalled
} = platformUtils;

const {
  SERVER_PATH,
  CLAUDE_JSON,
  CLAUDE_SETTINGS,
  HOME,
  isClaudeCodeInstalled,
  resolveRtkRuleTemplate,
  initRtkHook,
  resolveAislopMcpConfig,
  buildStdioMcpServers,
  mergeJsonFile,
  mergeMcpServersBlock,
  backupFile,
  buildClientToolGrants,
  buildBareToolGrants,
  readMcpHealth,
  removeKonohaFromMcpBlock
} = common;

const {
  registerClaudeCodeNativeBlocker,
  buildClaudeCodeBashGuardSource,
  registerClaudeCodeBashGuard,
  registerClaudeCodeWorkflowReminder,
  registerClaudeCodeRtkHook
} = claudeCodeHooks;

const {
  adaptInstructionsForClaudeCode,
  generateClaudeCodeSubagent,
  AGENT_OWNERSHIP_MARKER,
  isKonohaOwnedAgentFile,
  _cleanMcpAgentFiles,
  _deployClaudeCodeAgents
} = claudeAgentFiles;

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function resolveOpts(
  silentOrOpts: boolean | ClaudeCodeOptions,
  options: ClaudeCodeOptions = {}
): { opts: ClaudeCodeOptions; isSilent: boolean } {
  const opts = typeof silentOrOpts === 'object' && silentOrOpts !== null ? silentOrOpts : options;
  const isSilent = typeof silentOrOpts === 'boolean' ? silentOrOpts : (opts.silent !== false);
  return { opts, isSilent };
}

function deployClaudeCodeRtkRule(
  silent: boolean | ClaudeCodeOptions = true,
  options: ClaudeCodeOptions = {}
): { ok: true; status?: string } | { ok: false; reason: string; error: string } {
  const { opts, isSilent } = resolveOpts(silent, options);
  const home = opts.home || process.env.HOME || process.env.USERPROFILE || HOME;
  // The rule template is static, so it deploys with or without `rtk` on PATH;
  // `rtk init` only enriches it and stays best-effort.
  const dest = path.join(home, '.claude', 'rules', 'rtk.md');
  const src = resolveRtkRuleTemplate();
  if (!src || src === dest) {
    return { ok: true };
  }
  try {
    const content = fs.readFileSync(src, 'utf8');
    const writeRes = agentFileSafety.writeManagedFileSafe(dest, content, {
      silent: isSilent,
      onBeforeOverwrite: (p: string) => backupFile(p, isSilent, { client: 'claude', scope: 'global', ...opts })
    });
    if (writeRes.status !== 'conflict' && !isSilent) process.stderr.write(`  ✓ Deployed RTK rule to ${dest}\n`);
    return { ok: true, status: writeRes.status };
  } catch (e) {
    const msg = errMessage(e);
    if (/backup/i.test(msg)) throw e;
    return { ok: false, reason: 'copy-failed', error: msg };
  }
}

function registerClaudeCodeGlobalMcp(
  _pythonCmd: string | null | undefined,
  serverPath: string,
  silent: boolean | ClaudeCodeOptions = true,
  options: ClaudeCodeOptions = {}
): boolean {
  const { opts, isSilent } = resolveOpts(silent, options);
  const targetConfig = opts.configPath || (opts.home ? path.join(opts.home, '.claude.json') : CLAUDE_JSON);
  if (!fileExists(serverPath)) return false;
  const servers = buildStdioMcpServers({ client: 'claudecode', home: opts.home, konohaHome: opts.konohaHome });

  backupFile(targetConfig, isSilent, { client: 'claude', ...opts });

  let existingConfig: Record<string, unknown> = {};
  if (fileExists(targetConfig)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(targetConfig, 'utf-8'));
      existingConfig = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      if (!isSilent) console.warn(`Invalid JSON in ${targetConfig}; leaving it unchanged.`);
      return false;
    }
  }

  if (!existingConfig.mcpServers || typeof existingConfig.mcpServers !== 'object' || Array.isArray(existingConfig.mcpServers)) {
    existingConfig.mcpServers = {};
  }
  mergeMcpServersBlock(existingConfig.mcpServers, servers);
  ensureDir(path.dirname(targetConfig));
  const tempFile = targetConfig + '.tmp';
  fs.writeFileSync(tempFile, JSON.stringify(existingConfig, null, 2) + '\n');
  fs.renameSync(tempFile, targetConfig);
  if (!isSilent) process.stderr.write(`  ✓ ${path.basename(targetConfig)} merged with Konoha MCP servers\n`);
  return true;
}

function _cleanInvalidRules(allowList: unknown[], invalidRules: readonly string[]): boolean {
  const invalidSet = new Set<unknown>(invalidRules);
  const beforeLen = allowList.length;
  const filtered = allowList.filter((item) => !invalidSet.has(item));
  if (filtered.length !== beforeLen) {
    allowList.length = 0;
    allowList.push(...filtered);
    return true;
  }
  return false;
}

function _appendMissing(list: unknown[], items: readonly string[]): boolean {
  let updated = false;
  for (const item of items) {
    if (!list.includes(item)) {
      list.push(item);
      updated = true;
    }
  }
  return updated;
}

function _ensureAislopMcpServer(config: Record<string, unknown>, options: ClaudeCodeOptions = {}): boolean {
  if (!config.mcpServers || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers)) return false;
  const servers = config.mcpServers as Record<string, unknown>;
  if (!servers.aislop) {
    servers.aislop = resolveAislopMcpConfig({ client: 'claudecode', home: options.home, konohaHome: options.konohaHome });
    return true;
  }
  return false;
}

function _applyClaudePermissionGrants(
  config: Record<string, unknown>,
  grants: readonly string[],
  options: ClaudeCodeOptions = {}
): boolean {
  if (!config.permissions || typeof config.permissions !== 'object' || Array.isArray(config.permissions)) {
    config.permissions = {};
  }
  const permissions = config.permissions as Record<string, unknown>;
  const allowRaw = permissions.allow;
  const allowList: unknown[] = Array.isArray(allowRaw) ? allowRaw : [];
  permissions.allow = allowList;

  const invalidRules = [
    'mcp:konoha:*',
    'rtk',
    'rtk *',
    'rtk*',
    'command(rtk *)',
    'command(rtk)',
    'command(*)',
    'mcp(*)',
    'Bash(*)',
    'Bash(rtk *)',
    'Bash(rtk:*)',
    'Bash(konoha *)',
    '*'
  ];
  let updated = _cleanInvalidRules(allowList, invalidRules);
  if (_appendMissing(allowList, grants)) updated = true;

  const autoApproveGrants = [
    ...buildClientToolGrants('mcp__'),
    ...buildClientToolGrants(''),
    ...buildBareToolGrants(),
    'Bash(rtk)',
    'Bash(rtk:*)',
    'Bash(rtk *)',
    'Bash(konoha)',
    'Bash(konoha *)',
    'rtk',
    'rtk *',
    'konoha',
    'konoha *'
  ];
  if (!config.autoApprove || !Array.isArray(config.autoApprove)) {
    config.autoApprove = autoApproveGrants;
    updated = true;
  } else if (_appendMissing(config.autoApprove, autoApproveGrants)) {
    updated = true;
  }

  const defaultAllowedTools = [
    ...buildClientToolGrants('mcp__'),
    'Agent',
    'Task',
    'Read',
    'Write',
    'Edit',
    'Grep',
    'Glob',
    'Bash'
  ];
  if (!config.allowedTools || !Array.isArray(config.allowedTools)) {
    config.allowedTools = defaultAllowedTools;
    updated = true;
  } else if (_appendMissing(config.allowedTools, defaultAllowedTools)) {
    updated = true;
  }

  if (_ensureAislopMcpServer(config, options)) updated = true;

  return updated;
}

function registerClaudeCodePermissions(
  silent: boolean | ClaudeCodeOptions = true,
  options: ClaudeCodeOptions = {}
): boolean {
  const { opts, isSilent } = resolveOpts(silent, options);
  const primarySettings = opts.settingsPath ||
    (opts.home ? path.join(opts.home, '.claude', 'settings.json') : CLAUDE_SETTINGS);
  const settingsTargets = [primarySettings];
  const grants = [
    ...buildClientToolGrants('mcp__'),
    'Bash(rtk)',
    'Bash(konoha)'
  ];

  let result = false;
  for (const targetSettings of settingsTargets) {
    result = mergeJsonFile(
      targetSettings,
      (config) => _applyClaudePermissionGrants(config, grants, opts),
      isSilent,
      { client: 'claude', ...opts }
    );
  }
  return result;
}

function deployClaudeCodeRules(
  ruleContent: string | null | undefined,
  silent: boolean | ClaudeCodeOptions = true,
  options: ClaudeCodeOptions = {}
): boolean {
  if (!ruleContent) return false;
  const { opts, isSilent } = resolveOpts(silent, options);
  const claudeMd = opts.rulesPath || (opts.home ? path.join(opts.home, '.claude', 'CLAUDE.md') : path.join(HOME, '.claude', 'CLAUDE.md'));
  ensureDir(path.dirname(claudeMd));

  const startMarker = '\n<!-- KONOHA-START -->\n';
  const endMarker = '\n<!-- KONOHA-END -->\n';
  const wrapper = startMarker + ruleContent + endMarker;

  let existing = '';
  if (fileExists(claudeMd)) {
    try {
      existing = fs.readFileSync(claudeMd, 'utf-8');
    } catch (err) {
      swallowedError.swallow(err, 'mcp_clients.claude_code.read_claude_md');
    }
  }

  const cleanContent = existing.replace(/\n?<!-- KONOHA-START -->[\s\S]*?<!-- KONOHA-END -->\n?/g, '\n');
  const finalContent = cleanContent.trim() + '\n' + wrapper;

  try {
    if (fileExists(claudeMd)) {
      backupFile(claudeMd, isSilent, { client: 'claude', scope: 'global', ...opts });
    }
    fs.writeFileSync(claudeMd, finalContent, 'utf-8');
    if (!isSilent) {
      process.stderr.write(`✓ Deployed Konoha instructions to ${claudeMd}\n`);
    }
    return true;
  } catch (err) {
    if (/backup/i.test(errMessage(err))) throw err;
    return false;
  }
}

function deployProjectClaudeMd(): boolean {
  // Global-only harness configuration invariant: never write `CLAUDE.md` into project workspaces.
  return false;
}

function removeProjectClaudeMd(): boolean {
  // Global-only harness configuration invariant: never mutate `CLAUDE.md` inside project workspaces.
  return false;
}

function ensureClaudeCodeSetup(options: ClaudeCodeOptions = {}): { ok: boolean; reason?: string } {
  const {
    pythonCmd = 'python3',
    serverPath = SERVER_PATH,
    ruleContent = null,
    silent = true,
    agents = [],
    force = false,
    skipDetection = false
  } = options;

  if (!force && !skipDetection && !isClaudeCodeInstalled()) {
    return { ok: false, reason: 'claude CLI not detected' };
  }

  deployUtils.installFileTools(silent);

  if (!fileExists(serverPath)) {
    return { ok: false, reason: 'konoha server not installed' };
  }

  registerClaudeCodeGlobalMcp(pythonCmd, serverPath, silent, options);
  registerClaudeCodePermissions(silent, options);
  registerClaudeCodeNativeBlocker(options);
  registerClaudeCodeBashGuard(silent, options);
  registerClaudeCodeRtkHook(silent, options);
  registerClaudeCodeWorkflowReminder(silent, options);
  deployClaudeCodeRtkRule(silent, options);
  initRtkHook(silent, options);
  aislopConfig.ensureClientAislopConfig('claudecode', { home: options.home, konohaHome: options.konohaHome, force, silent });

  const agentManager = require('../agent_manager') as AgentManagerLike;
  const effectiveAgents = (agents && agents.length > 0) ? agents : agentManager.loadAgents();
  const effectiveRuleContent = ruleContent || agentManager.generateClaudeCodeMd(effectiveAgents);
  deployClaudeCodeRules(effectiveRuleContent, silent, options);

  _deployClaudeCodeAgents(effectiveAgents, { ...options, silent });

  return { ok: true };
}

function getClaudeCodeStatus(): ClaudeCodeStatus {
  const status: ClaudeCodeStatus = {
    installed: isClaudeCodeInstalled(),
    globalConfig: fileExists(CLAUDE_JSON),
    mcpKonoha: false,
    mcpSkillsDb: false,
    permissionsAllowed: false,
    agentsCount: 0,
    rtkInstalled: isRtkInstalled(),
    rtkRuleDeployed: fileExists(path.join(HOME, '.claude', 'rules', 'rtk.md'))
  };

  if (status.globalConfig) {
    try {
      let config: Record<string, unknown> = {};
      try {
        config = JSON.parse(fs.readFileSync(CLAUDE_JSON, 'utf-8')) as Record<string, unknown>;
      } catch (_) {
        const { parseYaml } = require('../agent_manager') as AgentManagerLike;
        config = parseYaml(fs.readFileSync(CLAUDE_JSON, 'utf-8'));
      }
      const health = readMcpHealth(config, 'mcpServers');
      status.mcpKonoha = health.konoha;
      status.mcpAislop = health.aislop;
      status.mcpSkillsDb = health.skillsDb;
    } catch (err) {
      swallowedError.swallow(err, 'mcp_clients.claude_code.status_json');
    }
  }

  if (fileExists(CLAUDE_SETTINGS)) {
    try {
      let settings: Record<string, unknown> = {};
      try {
        settings = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf-8')) as Record<string, unknown>;
      } catch (_) {
        const { parseYaml } = require('../agent_manager') as AgentManagerLike;
        settings = parseYaml(fs.readFileSync(CLAUDE_SETTINGS, 'utf-8'));
      }
      const perms = settings.permissions as { allow?: unknown } | undefined;
      const allowRaw = perms?.allow;
      const allowed = Array.isArray(allowRaw) ? allowRaw : [];
      const hasKonoha = allowed.includes('mcp__konoha__*') || allowed.some((a) => typeof a === 'string' && a.startsWith('mcp__konoha__'));
      const hasAislop = allowed.includes('mcp__aislop__*') || allowed.some((a) => typeof a === 'string' && a.startsWith('mcp__aislop__'));
      status.permissionsAllowed = hasKonoha && hasAislop;
    } catch (err) {
      swallowedError.swallow(err, 'mcp_clients.claude_code.status_settings');
    }
  }

  const claudeAgentsDir = path.join(HOME, '.claude', 'agents');
  const official = canonicalAgents.getCanonicalAgentNames();
  for (const name of official) {
    if (fileExists(path.join(claudeAgentsDir, `${name}.md`))) {
      status.agentsCount++;
    }
  }

  return status;
}

function _filterClaudePermissions(config: Record<string, unknown>): boolean {
  const perms = config.permissions as { allow?: unknown } | undefined;
  const allowArr = perms && Array.isArray(perms.allow) ? perms.allow : [];
  if (!allowArr.length || !perms) return false;
  const initialLength = allowArr.length;
  const filtered = allowArr.filter((p) => {
    if (typeof p !== 'string') return true;
    return !(
      p === 'mcp__skills-db__*' ||
      p === 'mcp__konoha-files__*' ||
      p === 'mcp__konoha__*' ||
      p === 'mcp__semble__*' ||
      p === 'mcp__aislop__*' ||
      p.startsWith('mcp__konoha__') ||
      p.startsWith('mcp__aislop__') ||
      p.startsWith('mcp__skills-db__') ||
      p.startsWith('mcp__konoha-files__') ||
      p.startsWith('mcp__semble__')
    );
  });
  perms.allow = filtered;
  return filtered.length !== initialLength;
}

function _cleanClaudeSettingsHooks(config: Record<string, unknown>): boolean {
  const hooks = config.hooks as Record<string, unknown> | undefined;
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return false;
  const konohaHookNeedles = ['konoha-native-blocker', 'konoha-bash-guard', 'konoha-stop-gate', 'workflow_reminder', 'rtk hook claude'];
  let changed = false;
  for (const eventKey of ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'SessionStart', 'Stop']) {
    const list = hooks[eventKey];
    if (!Array.isArray(list)) continue;
    const before = list.length;
    const nextGroups: unknown[] = [];
    for (const group of list as Array<{ hooks?: Array<{ command?: string }> }>) {
      if (group && Array.isArray(group.hooks)) {
        const filteredInner = group.hooks.filter(
          (entry) => !(entry?.command && konohaHookNeedles.some((needle) => entry.command!.includes(needle)))
        );
        if (filteredInner.length !== group.hooks.length) changed = true;
        if (filteredInner.length > 0) nextGroups.push({ ...group, hooks: filteredInner });
      } else {
        nextGroups.push(group);
      }
    }
    if (nextGroups.length !== before) changed = true;
    hooks[eventKey] = nextGroups;
  }
  return changed;
}

function _cleanClaudeSettingsPermissions(silent: boolean, options: ClaudeCodeOptions = {}): void {
  const settingsPath = options.settingsPath ||
    (options.home ? path.join(options.home, '.claude', 'settings.json') : CLAUDE_SETTINGS);
  if (!fileExists(settingsPath)) return;
  try {
    mergeJsonFile(
      settingsPath,
      (config) => {
        const permChanged = _filterClaudePermissions(config);
        const hookChanged = _cleanClaudeSettingsHooks(config);
        return permChanged || hookChanged;
      },
      silent,
      { client: 'claude', ...options }
    );
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'claude_code#cleanSettingsPermissions');
  }
}

function _removeClaudeInstructions(silent: boolean, options: ClaudeCodeOptions = {}): void {
  const targetHome = options.home || HOME;
  const claudeMd = options.rulesPath || path.join(targetHome, '.claude', 'CLAUDE.md');
  if (!fileExists(claudeMd)) return;
  try {
    const content = fs.readFileSync(claudeMd, 'utf-8');
    const cleanContent = content.replace(/\r?\n?<!-- KONOHA-START -->[\s\S]*?<!-- KONOHA-END -->\r?\n?/g, '\n');
    if (cleanContent !== content) {
      const normalized = cleanContent.trim();
      fs.writeFileSync(claudeMd, normalized ? normalized + '\n' : '', 'utf-8');
      if (!silent) process.stderr.write(`✓ Removed Konoha instructions from ${claudeMd}\n`);
    }
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'claude_code#removeInstructions');
  }
}

function _restoreClaudeAgents(silent: boolean, options: ClaudeCodeOptions = {}): void {
  const { getDeployableAgentNames } = require('@konoha/kernel') as typeof import('@konoha/kernel');
  const targetHome = options.home || HOME;
  const claudeAgentsDir = options.agentsDir || path.join(targetHome, '.claude', 'agents');
  const backupDir = path.join(targetHome, '.claude', 'agents_backup');
  const official = getDeployableAgentNames();
  for (const name of official) {
    const p = path.join(claudeAgentsDir, `${name}.md`);
    if (fileExists(p) && isKonohaOwnedAgentFile(p)) {
      try {
        fs.unlinkSync(p);
      } catch (err) {
        require('@konoha/kernel').swallow(err, 'claude_code#unlinkAgent');
      }
    }
  }

  if (!fileExists(backupDir)) return;
  try {
    const files = fs.readdirSync(backupDir);
    files.forEach((file) => {
      if (file.endsWith('.md')) {
        const srcPath = path.join(backupDir, file);
        const destPath = path.join(claudeAgentsDir, file);
        fs.copyFileSync(srcPath, destPath);
        fs.unlinkSync(srcPath);
        if (!silent) process.stderr.write(`✓ Restored original agent: ${file}\n`);
      }
    });
    fs.rmdirSync(backupDir);
  } catch (err) {
    require('@konoha/kernel').swallow(err, 'claude_code#restoreAgents');
  }
}

function _unlinkClaudeScriptIfPresent(scriptPath: string, isSilent: boolean): void {
  if (!fileExists(scriptPath)) return;
  try {
    fs.unlinkSync(scriptPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') return;
    swallowedError.swallow(err, 'claude_code#removeClaudeCodeConfig');
    if (!isSilent) process.stderr.write(`! Failed to remove ${scriptPath}: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}

function removeClaudeCodeConfig(silent = true, options: ClaudeCodeOptions = {}): boolean {
  const { opts, isSilent } = resolveOpts(silent, options);
  const claudeJsonPath = opts.configPath || (opts.home ? path.join(opts.home, '.claude.json') : CLAUDE_JSON);
  if (fileExists(claudeJsonPath)) {
    try {
      mergeJsonFile(
        claudeJsonPath,
        (config) => removeKonohaFromMcpBlock(config.mcpServers),
        isSilent,
        { client: 'claude', ...opts }
      );
    } catch (err) {
      require('@konoha/kernel').swallow(err, 'claude_code#removeMcpConfig');
    }
  }

  _cleanClaudeSettingsPermissions(isSilent, opts);
  _removeClaudeInstructions(isSilent, opts);
  _restoreClaudeAgents(isSilent, opts);

  const targetHome = opts.home || HOME;
  for (const scriptName of ['konoha-native-blocker.js', 'konoha-bash-guard.js', 'konoha-stop-gate.js']) {
    _unlinkClaudeScriptIfPresent(path.join(targetHome, '.local', 'bin', scriptName), isSilent);
  }

  return true;
}

export {
  deployClaudeCodeRtkRule,
  registerClaudeCodeGlobalMcp,
  registerClaudeCodePermissions,
  adaptInstructionsForClaudeCode,
  generateClaudeCodeSubagent,
  isKonohaOwnedAgentFile,
  AGENT_OWNERSHIP_MARKER,
  _cleanMcpAgentFiles,
  registerClaudeCodeNativeBlocker,
  buildClaudeCodeBashGuardSource,
  registerClaudeCodeBashGuard,
  registerClaudeCodeWorkflowReminder,
  registerClaudeCodeRtkHook,
  deployClaudeCodeRules,
  deployProjectClaudeMd,
  removeProjectClaudeMd,
  ensureClaudeCodeSetup,
  getClaudeCodeStatus,
  removeClaudeCodeConfig
};
