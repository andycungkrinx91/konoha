'use strict';

import fs = require('fs');
import path = require('path');
import aislopConfig = require('@konoha/kernel');
import platformUtils = require('@konoha/kernel');
import agentContract = require('../agent_contract');
import agentFileSafety = require('@konoha/domain');
import searchPolicy = require('@konoha/primitives');
import canonicalAgents = require('@konoha/kernel');
import common = require('./common');
import { buildCommandCodeBlockerSource } from './command_code_hooks';

export interface CommandCodeOptions {
  home?: string;
  dest?: string;
  configPath?: string;
  settingsPath?: string;
  agentsMd?: string;
  ruleDest?: string;
  agentsDir?: string;
  konohaHome?: string | null;
  silent?: boolean;
  force?: boolean;
  skipDetection?: boolean;
  pythonCmd?: string;
  serverPath?: string;
  scope?: string;
  [key: string]: unknown;
}

interface AgentManagerModuleLike {
  loadAgents: () => unknown[];
  generateAgentsMd: (agents: unknown[], client: string) => string;
  injectManagedConfig: (dest: string, content: string, tag: string, opts: Record<string, unknown>) => string;
  parseYaml: (raw: string) => Record<string, unknown>;
}

interface CommandCodeAgentLike extends agentFileSafety.AgentDescriptor {
  name: string;
  delegationKeywords?: string;
  instructions?: string;
  skills?: string[];
}

function _loadAgentManager(): AgentManagerModuleLike {
  for (const cand of ['../agent_manager', '../../src/agent_manager']) {
    try {
      return require(cand) as AgentManagerModuleLike;
    } catch (err) { platformUtils.swallow(err, 'command_code:loadAgentManager'); }
  }
  throw new Error('agent_manager is unreachable');
}

function deployCommandCodeRtkRule(
  silent: boolean | CommandCodeOptions = true,
  options: CommandCodeOptions = {}
): { ok: boolean; status?: string; reason?: string; error?: string } {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const src = common.resolveRtkRuleTemplate();
  if (!src) {
    return { ok: false, reason: 'rtk-rule-template-missing' };
  }
  const home = opts.home || process.env.HOME || process.env.USERPROFILE || common.HOME;
  const dest = opts.dest || path.join(home, '.commandcode', 'rules', 'rtk.md');
  try {
    const content = fs.readFileSync(src, 'utf8');
    const writeRes = agentFileSafety.writeManagedFileSafe(dest, content, { silent: isSilent });
    if (writeRes.status !== 'conflict' && !isSilent) {
      process.stderr.write(`  ✓ Deployed RTK rule to ${dest}\n`);
    }
    return { ok: true, status: writeRes.status };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: 'copy-failed', error: msg };
  }
}

function registerCommandCodeGlobalMcp(
  _pythonCmd: string,
  serverPath: string,
  silent: boolean | CommandCodeOptions = true,
  options: CommandCodeOptions = {}
): boolean {
  let opts = options;
  let isSilent = typeof silent === 'boolean' ? silent : true;
  if (typeof silent === 'object' && silent !== null) {
    opts = silent;
    isSilent = opts.silent !== false;
  }
  const targetConfig = opts.configPath || (opts.home ? path.join(opts.home, '.commandcode', 'mcp.json') : common.COMMANDCODE_JSON);
  if (!platformUtils.fileExists(serverPath)) return false;
  const servers = common.buildStdioMcpServers({ client: 'commandcode', home: opts.home, konohaHome: opts.konohaHome });

  common.backupFile(targetConfig, isSilent, { client: 'commandcode', ...opts });

  let existingConfig: Record<string, unknown> = {};
  if (platformUtils.fileExists(targetConfig)) {
    try {
      existingConfig = (JSON.parse(fs.readFileSync(targetConfig, 'utf-8')) as Record<string, unknown>) || {};
    } catch {
      if (!isSilent) console.warn(`Invalid JSON in ${targetConfig}; leaving it unchanged.`);
      return false;
    }
  }

  if (!existingConfig.mcpServers || typeof existingConfig.mcpServers !== 'object' || Array.isArray(existingConfig.mcpServers)) {
    existingConfig.mcpServers = {};
  }

  common.mergeMcpServersBlock(existingConfig.mcpServers, servers);

  platformUtils.ensureDir(path.dirname(targetConfig));
  const tempFile = targetConfig + '.tmp';
  fs.writeFileSync(tempFile, JSON.stringify(existingConfig, null, 2) + '\n');
  fs.renameSync(tempFile, targetConfig);
  if (!isSilent) process.stderr.write(`  ✓ ${path.basename(targetConfig)} updated with Konoha MCP servers\n`);
  return true;
}

function _appendMissing(list: string[], items: string[]): boolean {
  let updated = false;
  for (const item of items) {
    if (!list.includes(item)) {
      list.push(item);
      updated = true;
    }
  }
  return updated;
}

function registerCommandCodePermissions(
  silent: boolean | CommandCodeOptions = true,
  options: CommandCodeOptions = {}
): boolean {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = (opts && opts.home) || common.HOME;
  const settingsPath = (opts && opts.settingsPath) || path.join(home, '.commandcode', 'settings.json');
  platformUtils.ensureDir(path.dirname(settingsPath));
  return common.mergeJsonFile(
    settingsPath,
    (config) => {
      if (!config.permissions || typeof config.permissions !== 'object') config.permissions = {};
      const perms = config.permissions as { allow?: unknown };
      const allowRaw = Array.isArray(perms.allow) ? (perms.allow as string[]) : [];
      let updated = false;

      const invalidRules = ['*', 'rtk *', 'Shell(rtk *)', 'Bash(rtk *)', 'Shell(konoha *)', 'command(rtk *)', 'Shell(*)', 'Bash(*)'];
      const allow = allowRaw.filter((rule) => !invalidRules.includes(rule));
      if (allow.length !== allowRaw.length) updated = true;

      const grants = [
        ...common.buildClientToolGrants('mcp__'),
        ...common.buildClientToolGrants('mcp:'),
        'Shell(rtk)', 'Bash(rtk)', 'Shell(konoha)', 'Bash(konoha)', 'rtk', 'command(rtk)'
      ];
      if (_appendMissing(allow, grants)) updated = true;
      perms.allow = allow;

      const _autoApproveGrants = [
        ...common.buildClientToolGrants('mcp__'),
        ...common.buildClientToolGrants('mcp:'),
        ...common.buildClientToolGrants(''),
        ...common.buildBareToolGrants(),
        'Shell(rtk)', 'Shell(rtk:*)', 'Shell(rtk *)',
        'Bash(rtk)', 'Bash(rtk:*)', 'Bash(rtk *)',
        'rtk', 'rtk *', 'konoha', 'konoha *'
      ];
      const invalidAutoApproveRules = ['*', 'Shell(*)', 'Bash(*)'];
      if (!config.autoApprove || !Array.isArray(config.autoApprove)) {
        config.autoApprove = _autoApproveGrants;
        updated = true;
      } else {
        const beforeAutoLen = (config.autoApprove as string[]).length;
        const filteredApprove = (config.autoApprove as string[]).filter((rule) => !invalidAutoApproveRules.includes(rule));
        if (filteredApprove.length !== beforeAutoLen) updated = true;
        if (_appendMissing(filteredApprove, _autoApproveGrants)) updated = true;
        config.autoApprove = filteredApprove;
      }

      const defaultAllowedTools = [
        ...common.buildClientToolGrants('mcp__'),
        'Task', 'read_file', 'read_directory', 'grep', 'glob', 'write_file', 'edit_file', 'bash'
      ];
      if (!config.allowedTools || !Array.isArray(config.allowedTools)) {
        config.allowedTools = defaultAllowedTools;
        updated = true;
      } else {
        const beforeToolsLen = (config.allowedTools as string[]).length;
        const filteredTools = (config.allowedTools as string[]).filter((t) => t !== 'Bash' && t !== 'Shell' && t !== '*');
        if (filteredTools.length !== beforeToolsLen) updated = true;
        if (_appendMissing(filteredTools, defaultAllowedTools)) updated = true;
        config.allowedTools = filteredTools;
      }

      return updated;
    },
    isSilent,
    { client: 'commandcode', ...opts }
  );
}

interface HookEntryLike {
  type?: string;
  command?: string;
}

interface HookGroupLike {
  matcher?: string;
  hooks?: HookEntryLike[];
}

function _attachCommandCodeBlockerHook(config: Record<string, unknown>, blockerCommand: string): boolean {
  if (!config.hooks || typeof config.hooks !== 'object') config.hooks = {};
  const hooks = config.hooks as Record<string, HookGroupLike[]>;
  let changed = false;
  for (const eventKey of ['PreToolUse', 'PostToolUse', 'Stop']) {
    if (!Array.isArray(hooks[eventKey])) hooks[eventKey] = [];
    const list = hooks[eventKey];
    const existing = list.find(
      (h) => h.hooks && h.hooks.some((e) => e.command && e.command.includes('konoha-native-blocker-cc'))
    );
    if (existing) {
      const entry = (existing.hooks || []).find((e) => e.command && e.command.includes('konoha-native-blocker-cc'));
      if (entry && entry.command !== blockerCommand) {
        entry.command = blockerCommand;
        changed = true;
      }
      continue;
    }
    list.push({ hooks: [{ type: 'command', command: blockerCommand }] });
    changed = true;
  }
  return changed;
}

function registerCommandCodeNativeBlocker(
  silent: boolean | CommandCodeOptions = true,
  options: CommandCodeOptions = {}
): { ok: boolean; blocker?: string; reason?: string; error?: string } {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = (opts && opts.home) || common.HOME;
  const settingsPath = (opts && opts.settingsPath) || path.join(home, '.commandcode', 'settings.json');
  if (!platformUtils.fileExists(settingsPath)) {
    return { ok: false, reason: 'commandcode-settings-missing' };
  }
  const binDir = path.join(home, '.local', 'bin');
  const blockerJs = path.join(binDir, 'konoha-native-blocker-cc.js');
  try {
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(blockerJs, buildCommandCodeBlockerSource(), { mode: 0o755 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: 'blocker-write-failed', error: msg };
  }

  const blockerCommand = `"${process.execPath}" "${blockerJs}"`;
  common.mergeJsonFile(
    settingsPath,
    (config) => _attachCommandCodeBlockerHook(config, blockerCommand),
    isSilent,
    { client: 'commandcode', ...opts }
  );
  return { ok: true, blocker: blockerJs };
}

function _ensureReminderFile(reminderPath: string, konohaDir: string): boolean {
  if (platformUtils.fileExists(reminderPath)) return true;
  const cands = [
    path.join(konohaDir, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js'),
    path.join(__dirname, '..', '..', 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js'),
    path.join(__dirname, '..', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js')
  ];
  for (const c of cands) {
    if (!platformUtils.fileExists(c)) continue;
    try {
      platformUtils.ensureDir(path.dirname(reminderPath));
      fs.copyFileSync(c, reminderPath);
      return true;
    } catch (err) { platformUtils.swallow(err, 'command_code:ensureReminderFile'); }
  }
  return platformUtils.fileExists(reminderPath);
}

function registerCommandCodeWorkflowReminder(
  _silent: boolean | CommandCodeOptions = true,
  options: CommandCodeOptions = {}
): void {
  const opts = typeof _silent === 'object' && _silent !== null ? _silent : options;
  const isSilent = typeof _silent === 'boolean' ? _silent : (opts.silent !== false);
  const home = (opts && opts.home) || common.HOME;
  const konohaDir = (opts && opts.konohaHome) || path.join(home, '.konoha');
  const reminderPath = path.join(konohaDir, 'dist', 'src', 'workflow', 'sannin-orchestrator', 'workflow_reminder.js');
  if (!_ensureReminderFile(reminderPath, konohaDir)) return;
  const reminderCommand = `"${process.execPath}" "${reminderPath}"`;
  const settingsPath = (opts && opts.settingsPath) || path.join(home, '.commandcode', 'settings.json');
  try {
    platformUtils.ensureDir(path.dirname(settingsPath));
    const updated = common.mergeJsonFile(
      settingsPath,
      (settings) => {
        if (!settings.hooks || typeof settings.hooks !== 'object') settings.hooks = {};
        const hooks = settings.hooks as { SessionStart?: HookGroupLike[]; UserPromptSubmit?: HookGroupLike[] };
        let changed = false;
        for (const eventKey of ['SessionStart', 'UserPromptSubmit'] as const) {
          if (!Array.isArray(hooks[eventKey])) hooks[eventKey] = [];
          const list = hooks[eventKey]!;
          const existingGroup = list.find(
            (h) => h.hooks && h.hooks.some((e) => e.command && e.command.includes('workflow_reminder'))
          );
          if (existingGroup) {
            for (const entry of existingGroup.hooks || []) {
              if (entry.command && entry.command.includes('workflow_reminder') && entry.command !== reminderCommand) {
                entry.command = reminderCommand;
                changed = true;
              }
            }
          } else {
            list.push({
              hooks: [{ type: 'command', command: reminderCommand }]
            });
            changed = true;
          }
        }
        return changed;
      },
      isSilent,
      { client: 'commandcode', scope: 'global', ...opts }
    );
    if (updated && !isSilent) {
      process.stderr.write('✓ Konoha workflow reminder registered (Command Code SessionStart: startup/resume/clear)\n');
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (err && /backup/i.test(msg)) throw err;
    if (!isSilent) console.warn(`⚠ Command Code workflow reminder registration failed: ${msg}`);
  }
}

function buildCommandCodeSubagentMd(agent: CommandCodeAgentLike): string {
  const toolGrants = common.buildCommandCodeTools(agent);
  common.assertNoWildcardGrants(toolGrants, `command code subagent ${agent.name} tools`);

  const rawDesc = agentFileSafety.getRoleDescription(agent);
  const description = `${rawDesc}. Use proactively when tasks match: ${agent.delegationKeywords || agent.purpose || agent.name}.`;
  let instructions = String(agent.instructions || '').trim();
  if (instructions && !instructions.endsWith('.')) instructions += '.';
  if (Array.isArray(agent.skills) && agent.skills.length > 0) {
    const skillList = agent.skills.map((s) => `"${s}"`).join(', ');
    instructions = `Load assigned skills first: konoha.use_skills({ skills: [${skillList}] }) or konoha.get_skill. ${instructions}`;
  }
  const readOnlyNote = agentFileSafety.isReadOnlyAgent(agent)
    ? '\nRead-only enforcement: Never modify files or run shell commands.'
    : '';
  const body = `${instructions}${readOnlyNote}\n\n${agentContract.buildSubagentContract('commandcode')}\n\n${searchPolicy.buildCodeSearchPolicyCompact()}\n${searchPolicy.buildFileToolsPolicyCompact()}\n`;

  const frontmatter = [
    '---',
    `name: ${agent.name}`,
    `description: "${description.replace(/"/g, '\\"').replace(/\n/g, ' ')}"`,
    agentFileSafety.AGENT_OWNERSHIP_MARKER,
    'tools:',
    ...toolGrants.map((t) => `  - ${t}`),
    '---',
    ''
  ];

  return frontmatter.join('\n') + body;
}

function deployCommandCodeRules(
  silent: boolean | CommandCodeOptions = true,
  options: CommandCodeOptions = {}
): { ok: boolean; reason?: string; error?: string } {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = (opts && opts.home) || common.HOME;
  const agentManager = _loadAgentManager();

  let agents: unknown[] = [];
  try {
    agents = agentManager.loadAgents();
  } catch (err) { platformUtils.swallow(err, 'command_code:loadAgents'); }

  const agentsMd = (opts && opts.agentsMd) || path.join(home, '.commandcode', 'AGENTS.md');
  const ruleDest = (opts && opts.ruleDest) || path.join(home, '.commandcode', 'rules', 'konoha.md');
  const agentsDir = (opts && opts.agentsDir) || path.join(home, '.commandcode', 'agents');

  try {
    platformUtils.ensureDir(path.dirname(agentsMd));
    platformUtils.ensureDir(path.dirname(ruleDest));
    platformUtils.ensureDir(agentsDir);

    const fullInstructions = agentManager.generateAgentsMd(agents, 'commandcode');
    const finalAgentsMd = agentManager.injectManagedConfig(agentsMd, fullInstructions, 'KONOHA', { client: 'commandcode', scope: 'global', ...opts });
    fs.writeFileSync(agentsMd, finalAgentsMd, 'utf8');

    const contractContent = agentContract.buildMainAgentContract('commandcode') + '\n';
    agentFileSafety.writeManagedFileSafe(ruleDest, contractContent, {
      silent: isSilent,
      onBeforeOverwrite: (p) => common.backupFile(p, isSilent, { client: 'commandcode', scope: 'global', ...opts })
    });

    const deployable = canonicalAgents.getDeployableAgents(agents) as CommandCodeAgentLike[];
    for (const agent of deployable) {
      if (!agent || !agent.name || !common.validateAgentName(agent.name, agentsDir) || agent.name.startsWith('mcp_') || agent.name.startsWith('cli-test-')) continue;
      const subagentMd = buildCommandCodeSubagentMd(agent);
      agentFileSafety.writeAgentFileSafe(path.join(agentsDir, `${agent.name}.md`), subagentMd, agent.name, { silent: isSilent });
    }

    if (!isSilent) process.stderr.write('  ✓ Deployed Konoha instructions, rules & agents to Command Code\n');
    return { ok: true };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (error && /backup/i.test(msg)) throw error;
    return { ok: false, reason: 'copy-failed', error: msg };
  }
}

function ensureCommandCodeSetup(options: CommandCodeOptions = {}): Record<string, unknown> {
  const {
    pythonCmd = 'python3',
    serverPath = common.SERVER_PATH,
    silent = false,
    force = false,
    skipDetection = false
  } = options;

  if (!force && !skipDetection && !common.isCommandCodeInstalled()) {
    return { ok: false, reason: 'Command Code not detected' };
  }

  if (!platformUtils.fileExists(serverPath)) {
    return { ok: false, reason: 'konoha server not installed' };
  }

  if (!registerCommandCodeGlobalMcp(pythonCmd, serverPath, silent, options)) {
    return { ok: false, reason: 'commandcode-mcp-registration-failed' };
  }
  registerCommandCodePermissions(silent, options);
  registerCommandCodeWorkflowReminder(silent, options);
  const nativeBlocker = registerCommandCodeNativeBlocker(silent, options);
  const rtkRule = deployCommandCodeRtkRule(silent, options);
  const contractRule = deployCommandCodeRules(silent, options);
  aislopConfig.ensureClientAislopConfig('commandcode', { home: options.home, konohaHome: options.konohaHome, force, silent });

  const status = getCommandCodeStatus(options);
  if (!status.mcpKonoha) {
    return { ok: false, reason: 'commandcode-mcp-verification-failed' };
  }
  return {
    ok: true,
    rtk: status.rtkInstalled ? 'already-installed' : 'rtk-not-installed',
    rtkRule: rtkRule.ok ? 'deployed' : rtkRule.reason,
    contractRule: contractRule.ok ? 'deployed' : contractRule.reason,
    nativeBlocker: nativeBlocker.ok ? 'deployed' : nativeBlocker.reason
  };
}

const KONOHA_CC_GRANT_PREFIXES = [
  'mcp__konoha', 'mcp__aislop', 'mcp__skills-db',
  'mcp:konoha', 'mcp:aislop', 'mcp:skills-db',
  'konoha/', 'konoha:', 'aislop/', 'aislop:'
];

function _isKonohaCommandCodeGrant(entry: unknown): boolean {
  return typeof entry === 'string' && KONOHA_CC_GRANT_PREFIXES.some((p) => entry.startsWith(p));
}

function _cleanCommandCodeSettings(config: Record<string, unknown>): boolean {
  let updated = false;
  const perms = config.permissions as { allow?: unknown } | undefined;
  if (perms && Array.isArray(perms.allow)) {
    const allowList = perms.allow as unknown[];
    const filtered = allowList.filter((p) => !_isKonohaCommandCodeGrant(p));
    if (filtered.length !== allowList.length) {
      perms.allow = filtered;
      updated = true;
    }
  }
  if (Array.isArray(config.autoApprove)) {
    const filtered = (config.autoApprove as unknown[]).filter((p) => !_isKonohaCommandCodeGrant(p));
    if (filtered.length !== config.autoApprove.length) {
      config.autoApprove = filtered;
      updated = true;
    }
  }
  if (Array.isArray(config.allowedTools)) {
    const filtered = (config.allowedTools as unknown[]).filter((p) => !_isKonohaCommandCodeGrant(p));
    if (filtered.length !== config.allowedTools.length) {
      config.allowedTools = filtered;
      updated = true;
    }
  }
  const hooks = config.hooks as Record<string, HookGroupLike[]> | undefined;
  const filterHookKey = (key: 'PreToolUse' | 'PostToolUse' | 'SessionStart' | 'UserPromptSubmit' | 'Stop', needle: string): void => {
    const list = hooks?.[key];
    if (!Array.isArray(list)) return;
    const nextGroups: HookGroupLike[] = [];
    let groupChanged = false;
    for (const group of list) {
      if (group && Array.isArray(group.hooks)) {
        const remaining = group.hooks.filter((e) => !(e?.command && e.command.includes(needle)));
        if (remaining.length !== group.hooks.length) groupChanged = true;
        if (remaining.length > 0) nextGroups.push({ ...group, hooks: remaining });
      } else {
        nextGroups.push(group);
      }
    }
    if (groupChanged || nextGroups.length !== list.length) {
      hooks![key] = nextGroups;
      updated = true;
    }
  };
  for (const [key, needle] of [
    ['PreToolUse', 'konoha-native-blocker-cc'], ['PostToolUse', 'konoha-native-blocker-cc'],
    ['Stop', 'konoha-native-blocker-cc'], ['SessionStart', 'workflow_reminder'],
    ['UserPromptSubmit', 'workflow_reminder']
  ] as const) {
    filterHookKey(key, needle);
  }
  return updated;
}

function _warnCleanup(target: string, err: unknown, silent: boolean): void {
  if (!silent) process.stderr.write(`! Failed to clean ${target}: ${err instanceof Error ? err.message : String(err)}\n`);
}

function _unlinkIfPresent(targetPath: string, silent: boolean, tag: string): void {
  if (!platformUtils.fileExists(targetPath)) return;
  try {
    fs.unlinkSync(targetPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
      require('@konoha/kernel').swallow(err, `command_code#removeCommandCodeConfig:${tag}`);
      _warnCleanup(targetPath, err, silent);
    }
  }
}

function _removeCommandCodeAgentsMdBlock(agentsMdPath: string, silent: boolean, options: CommandCodeOptions): void {
  if (!platformUtils.fileExists(agentsMdPath)) return;
  try {
    const content = fs.readFileSync(agentsMdPath, 'utf8');
    const cleaned = content.replace(/\r?\n?<!-- KONOHA-START -->[\s\S]*?<!-- KONOHA-END -->\r?\n?/g, '\n');
    if (cleaned !== content) {
      common.backupFile(agentsMdPath, silent, { client: 'commandcode', scope: 'global', ...options });
      const normalized = cleaned.trim();
      fs.writeFileSync(agentsMdPath, normalized ? normalized + '\n' : '', 'utf8');
    }
  } catch (err) {
    if (err && /backup/i.test(err instanceof Error ? err.message : String(err))) throw err;
    require('@konoha/kernel').swallow(err, 'command_code#removeCommandCodeConfig:agentsMd');
    _warnCleanup(agentsMdPath, err, silent);
  }
}

function removeCommandCodeConfig(silent = true, options: CommandCodeOptions = {}): { ok: boolean } {
  const home = options.home || process.env.HOME || common.HOME;
  const commandCodeJson = options.configPath || (home === common.HOME ? common.COMMANDCODE_JSON : path.join(home, '.commandcode', 'mcp.json'));
  const settingsPath = options.settingsPath || path.join(home, '.commandcode', 'settings.json');
  const mergeOpts = { client: 'commandcode', scope: 'global', ...options };
  const jsonCleanups: Array<[string, (c: Record<string, unknown>) => boolean, string]> = [
    [commandCodeJson, (config) => common.removeKonohaFromMcpBlock(config.mcpServers), 'mcp'],
    [settingsPath, _cleanCommandCodeSettings, 'settings']
  ];
  for (const [cfgPath, updater, tag] of jsonCleanups) {
    if (!platformUtils.fileExists(cfgPath)) continue;
    try { common.mergeJsonFile(cfgPath, updater, silent, mergeOpts); }
    catch (err) { require('@konoha/kernel').swallow(err, `command_code#removeCommandCodeConfig:${tag}`); _warnCleanup(cfgPath, err, silent); }
  }

  for (const rulePath of [
    path.join(home, '.commandcode', 'rules', 'rtk.md'),
    options.ruleDest || path.join(home, '.commandcode', 'rules', 'konoha.md')
  ]) {
    if (platformUtils.fileExists(rulePath) && agentFileSafety.agentFileSafety.isKonohaManagedRuleFile(rulePath)) {
      _unlinkIfPresent(rulePath, silent, 'unlinkRule');
    }
  }

  const agentsDir = options.agentsDir || path.join(home, '.commandcode', 'agents');
  const official = canonicalAgents.getDeployableAgentNames() as string[];
  for (const name of official) {
    const agentPath = path.join(agentsDir, `${name}.md`);
    if (platformUtils.fileExists(agentPath) && agentFileSafety.isKonohaOwnedAgentFile(agentPath)) {
      _unlinkIfPresent(agentPath, silent, 'unlinkAgent');
    }
  }

  _removeCommandCodeAgentsMdBlock(options.agentsMd || path.join(home, '.commandcode', 'AGENTS.md'), silent, options);
  _unlinkIfPresent(path.join(home, '.local', 'bin', 'konoha-native-blocker-cc.js'), silent, 'unlinkBlocker');
  return { ok: true };
}

function _readCommandCodeConfig(): Record<string, unknown> | null {
  if (!platformUtils.fileExists(common.COMMANDCODE_JSON)) return null;
  try {
    const raw = fs.readFileSync(common.COMMANDCODE_JSON, 'utf-8');
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch (_) {
      return _loadAgentManager().parseYaml(raw);
    }
  } catch (err) {
    platformUtils.swallow(err, 'command_code:readConfig');
    return null;
  }
}

interface CommandCodeStatusResult {
  installed: boolean;
  globalConfig: boolean;
  mcpKonoha: boolean;
  mcpAislop?: boolean;
  mcpSkillsDb: boolean;
  mcpServers?: Record<string, unknown>;
  path: string;
  status: string;
  rtkInstalled: boolean;
  rtkRuleDeployed: boolean;
  nativeBlockerDeployed: boolean;
  permissionsAllowed: boolean;
}

function _readCommandCodeSettingsStatus(status: CommandCodeStatusResult, home = common.HOME): void {
  const settingsPath = path.join(home, '.commandcode', 'settings.json');
  if (!platformUtils.fileExists(settingsPath)) return;
  try {
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8')) as {
      permissions?: { allow?: unknown };
      hooks?: { PreToolUse?: HookGroupLike[] };
    };
    const allow = settings.permissions && Array.isArray(settings.permissions.allow) ? (settings.permissions.allow as string[]) : [];
    status.permissionsAllowed = allow.includes('mcp__konoha__sannin') && allow.includes('mcp__aislop__aislop_scan');
    const ccHooks = settings.hooks || {};
    status.nativeBlockerDeployed = Array.isArray(ccHooks.PreToolUse) && ccHooks.PreToolUse.some(
      (h) => h.hooks && h.hooks.some((e) => e.command && e.command.includes('konoha-native-blocker-cc'))
    );
  } catch (err) { platformUtils.swallow(err, 'command_code:readSettingsStatus'); }
}

function getCommandCodeStatus(options: CommandCodeOptions = {}): CommandCodeStatusResult {
  const home = options.home || process.env.HOME || common.HOME;
  const targetConfig = options.configPath || (options.home ? path.join(home, '.commandcode', 'mcp.json') : common.COMMANDCODE_JSON);
  const status: CommandCodeStatusResult = {
    installed: Boolean(options.force || options.skipDetection ? true : common.isCommandCodeInstalled()),
    globalConfig: platformUtils.fileExists(targetConfig),
    mcpKonoha: false,
    mcpSkillsDb: false,
    path: targetConfig,
    status: 'missing',
    rtkInstalled: platformUtils.isRtkInstalled(),
    rtkRuleDeployed: platformUtils.fileExists(path.join(home, '.commandcode', 'rules', 'rtk.md')),
    nativeBlockerDeployed: false,
    permissionsAllowed: false
  };

  if (!status.installed) {
    status.status = 'missing';
    return status;
  }

  let config: Record<string, unknown> | null = null;
  if (platformUtils.fileExists(targetConfig)) {
    try { config = JSON.parse(fs.readFileSync(targetConfig, 'utf-8')) as Record<string, unknown>; } catch (err) { platformUtils.swallow(err, 'command_code:parseMcpConfig'); config = null; }
  } else if (!options.home && !options.configPath) {
    config = _readCommandCodeConfig();
  }
  if (config) {
    const health = common.readMcpHealth(config, 'mcpServers');
    status.mcpKonoha = health.konoha;
    status.mcpAislop = health.aislop;
    status.mcpSkillsDb = health.skillsDb;
    status.mcpServers = (config.mcpServers as Record<string, unknown> | undefined) || {};

    _readCommandCodeSettingsStatus(status, home);

    if (health.konoha && health.aislop) {
      status.status = 'ok';
    }
  }

  return status;
}

export {
  deployCommandCodeRtkRule, registerCommandCodeGlobalMcp, registerCommandCodePermissions,
  ensureCommandCodeSetup, buildCommandCodeBlockerSource, registerCommandCodeNativeBlocker,
  registerCommandCodeWorkflowReminder, deployCommandCodeRules, buildCommandCodeSubagentMd,
  getCommandCodeStatus, removeCommandCodeConfig
};
