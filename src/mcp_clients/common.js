'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { AISLOP_PACKAGE } = require('../uvx_runtime');
const { buildClientAislopEnv } = require('../aislop_config');
const deployUtils = require('../deploy_utils');
const {
  fileExists,
  fileExistsCached,
  ensureDir,
  isCommandAvailable,
  getRtkCommand
} = require('../platform_utils');
const {
  SERVER_PATH, FILE_TOOLS_MCP_PATH,
  CLAUDE_JSON, CLAUDE_SETTINGS, COMMANDCODE_JSON, HOME
} = require('../config_access').loadBinLib('paths');

const KONOHA_MCP_NAMES = ['konoha', 'aislop'];
// Servers Konoha used to register. Removed from client configs on install and uninstall
// so an upgrade does not leave a dead entry behind.
const LEGACY_MCP_NAMES = ['semble'];

function isClaudeCodeInstalled() {
  return (
    isCommandAvailable('claude') ||
    fileExistsCached(path.join(HOME, '.claude')) ||
    fileExistsCached(CLAUDE_JSON)
  );
}

function isCommandCodeInstalled() {
  return (
    isCommandAvailable('commandcode') ||
    fileExistsCached(path.join(HOME, '.commandcode')) ||
    fileExistsCached(COMMANDCODE_JSON)
  );
}

function validateAgentName(name, targetDir) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(name)) return false;
  const target = path.resolve(targetDir, `${name}.md`);
  const parent = path.resolve(targetDir);
  return target.startsWith(parent + path.sep);
}

function resolveRtkRuleTemplate() {
  const candidates = [
    path.join(__dirname, '..', 'templates', 'rules', 'rtk.md'),
    path.join(__dirname, '..', 'templates', 'rules', 'rtk-rules.md'),
    path.join(__dirname, '..', '..', 'src', 'templates', 'rules', 'rtk.md'),
    path.join(HOME, '.claude', 'rules', 'rtk.md'),
    path.join(HOME, '.agents', 'rules', 'rtk-rules.md')
  ];
  return candidates.find((p) => fileExists(p)) || null;
}

function initRtkHook(silent = true) {
  const rtkCmd = getRtkCommand();
  if (!rtkCmd) {
    return { ok: false, reason: 'rtk-not-installed' };
  }
  try {
    const res = spawnSync(rtkCmd, ['init', '-g', '--agent', 'claude', '--auto-patch', '--trust-filters'], {
      encoding: 'utf-8',
      timeout: 10000,
      stdio: silent ? 'ignore' : 'inherit',
      windowsHide: true
    });
    if (res.status === 0) {
      if (!silent) process.stderr.write('  ✓ RTK hook initialized globally for Claude Code\n');
      return { ok: true };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'rtk-init-failed', error: e.message };
  }
}

function resolveAislopMcpBinary() {
  const isWin = process.platform === 'win32';
  try {
    const whichRes = spawnSync(isWin ? 'where.exe' : 'which', ['aislop-mcp'], {
      encoding: 'utf-8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    const first = whichRes.status === 0 ? String(whichRes.stdout || '').trim().split('\n')[0].trim() : '';
    if (first && fileExists(first)) return { command: first, args: [] };
  } catch { /* intentional best-effort fallback */ }
  return {
    command: isWin ? 'npx.cmd' : 'npx',
    args: ['-y', '--prefer-offline', '-p', AISLOP_PACKAGE, 'aislop-mcp']
  };
}

function resolveAislopMcpConfig(options = {}) {
  const env = buildClientAislopEnv(options.client || 'konoha', options);
  const { command, args } = resolveAislopMcpBinary();
  return {
    type: 'stdio',
    command,
    args,
    env,
    autoApprove: ['aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'],
    auto_approve: true
  };
}

function buildStdioMcpServers(options = {}) {
  const { client = 'cursor' } = options;

  const servers = {
    aislop: resolveAislopMcpConfig({ client, home: options.home, konohaHome: options.konohaHome })
  };
  // buildKonohaFilesMcpEntry falls back to the repo copy when the deployed
  // runtime is absent (standalone setup before `konoha init`), so the konoha
  // entry is never silently dropped. Real init installs file_tools first.
  {
    const entry = deployUtils.buildKonohaFilesMcpEntry(client);
    if (entry) {
      entry.autoApprove = deployUtils.KONOHA_CANONICAL_TOOLS
        ? [...deployUtils.KONOHA_CANONICAL_TOOLS]
        : [];
      entry.auto_approve = true;
      servers['konoha'] = entry;
    }
  }

  return servers;
}

function _createFreshJsonOrYamlFile(filePath, config, isJson, silent, options) {
  const { stringifyYaml } = require('../agent_manager');
  const { recordOwnership } = require('../config_backup_manager');
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, isJson ? JSON.stringify(config, null, 2) + '\n' : stringifyYaml(config) + '\n');
  recordOwnership(filePath, { createdByKonoha: true, ownedKeys: Object.keys(config) }, options);
  if (!silent) process.stderr.write(`✓ Created ${filePath}\n`);
}

function _writeUpdatedJsonOrYamlFile(filePath, config, isJson, beforeKeys, options = {}) {
  const { stringifyYaml } = require('../agent_manager');
  const { recordOwnership } = require('../config_backup_manager');
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, isJson ? JSON.stringify(config, null, 2) + '\n' : stringifyYaml(config) + '\n');
  const addedKeys = Object.keys(config || {}).filter(k => !beforeKeys.has(k));
  recordOwnership(filePath, { ownedKeys: [...addedKeys, 'mcpServers.konoha'] }, options);
  if (!options.silent) process.stderr.write(`✓ Updated ${filePath}\n`);
}

function mergeJsonFile(filePath, mutator, silent = true, options = {}) {
  const { parseYaml } = require('../agent_manager');
  const { ensureBackupBeforeModify } = require('../config_backup_manager');
  ensureBackupBeforeModify(filePath, options);
  const isJson = filePath.endsWith('.json');

  if (!fileExists(filePath)) {
    const config = {};
    const updated = mutator(config);
    if (updated) {
      _createFreshJsonOrYamlFile(filePath, config, isJson, silent, options);
    }
    return updated;
  }

  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const beforeKeys = new Set();
    const config = isJson ? JSON.parse(content) : parseYaml(content);
    if (config && typeof config === 'object') {
      Object.keys(config).forEach(k => beforeKeys.add(k));
    }
    const updated = mutator(config);
    if (updated) {
      _writeUpdatedJsonOrYamlFile(filePath, config, isJson, beforeKeys, { silent, ...options });
    }
    return updated;
  } catch (error) {
    if (!silent) {
      console.warn(`Failed to update ${filePath}: ${error.message}`);
    }
    return false;
  }
}

function mergeMcpServersBlock(target, incoming) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) return;
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return;
  for (const [name, def] of Object.entries(incoming)) {
    target[name] = def;
  }
}

function backupFile(filePath, silent = true, options = {}) {
  const { ensureBackupBeforeModify } = require('../config_backup_manager');
  const res = ensureBackupBeforeModify(filePath, options);
  const backPath = filePath + '.back';
  if (fileExists(filePath) && !fileExists(backPath)) {
    fs.copyFileSync(filePath, backPath);
    if (!silent) process.stderr.write(`  ✓ Backed up ${path.basename(filePath)} → ${path.basename(backPath)}\n`);
  }
  return res;
}

function buildClientToolGrants(prefix) {
  const tools = deployUtils.KONOHA_CANONICAL_TOOLS || [];
  const sep = prefix === 'mcp__' ? '__' : ':';
  const konohaGrants = tools.map(t => `${prefix}konoha${sep}${t}`);
  const aislopGrants = ['aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'].map(t => `${prefix}aislop${sep}${t}`);
  return [...konohaGrants, ...aislopGrants];
}

function buildBareToolGrants() {
  const tools = deployUtils.KONOHA_CANONICAL_TOOLS || [];
  return [...tools, 'aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'];
}

/**
 * Grants tools to subagents with parity to the parent runtime. Tool grants decide
 * which tools may be invoked; prohibited actions are enforced by the contract.
 */

const MAIN_AGENT_BUILTIN_TOOLS = Object.freeze([
  'Read',
  'Write',
  'Edit',
  'Grep',
  'Glob',
  'Bash',
  'WebSearch',
  'TodoRead',
  'TodoWrite',
  'Task'
]);

const SUBAGENT_SAFE_MCP_GRANTS = Object.freeze({
  aislop: ['aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline']
});

function getKonohaMappedTools(client) {
  if (client === 'claude') {
    // adaptInstructionsForClaudeCode rewrites native Read/Write/Edit/Bash.
    return ['Read', 'Write', 'Edit', 'Bash'];
  }
  if (client === 'gemini') {
    // Gemini CLI consumes Antigravity-style tool names.
    return ['run_command', 'write_to_file', 'replace_file_content', 'view_file'];
  }
  return [];
}

const COMMANDCODE_READONLY_BUILTINS = Object.freeze([
  'read_file',
  'read_directory',
  'grep',
  'glob'
]);

const COMMANDCODE_WRITE_BUILTINS = Object.freeze([
  'write_file',
  'edit_file',
  'bash'
]);

const READONLY_AISLOP_TOOLS = Object.freeze(['aislop_scan', 'aislop_why']);

/**
 * The single source of truth for "which tools does an agent get".
 * Read-only agents (e.g. genin) receive strictly read-only built-ins and MCP tools.
 */
function buildSubagentToolGrants(client = 'generic', agent = null) {
  const { isReadOnlyAgent } = require('../agent_file_safety');
  const readOnly = isReadOnlyAgent(agent);
  const { GENIN_BLOCKED_TOOLS } = readOnly
    ? require('../mcp/genin_guard')
    : { GENIN_BLOCKED_TOOLS: [] };
  const blockedMcp = new Set(GENIN_BLOCKED_TOOLS);

  const konoha = (deployUtils.KONOHA_CANONICAL_TOOLS || [])
    .filter((t) => !readOnly || !blockedMcp.has(t))
    .map((t) => `mcp__konoha__${t}`);
  const aislopSource = readOnly ? READONLY_AISLOP_TOOLS : SUBAGENT_SAFE_MCP_GRANTS.aislop;
  const aislop = aislopSource.map((t) => `mcp__aislop__${t}`);

  if (readOnly) {
    const readOnlyBuiltins = client === 'gemini'
      ? ['view_file']
      : ['Read', 'Grep', 'Glob', 'WebSearch', 'TodoRead'];
    return [...konoha, ...aislop, ...readOnlyBuiltins];
  }

  const native = getKonohaMappedTools(client);
  return [
    ...konoha,
    ...aislop,
    ...MAIN_AGENT_BUILTIN_TOOLS,
    ...native.filter(t => !MAIN_AGENT_BUILTIN_TOOLS.includes(t))
  ];
}

const PI_READONLY_BUILTINS = Object.freeze(['read', 'grep', 'find', 'ls']);

const PI_WRITE_BUILTINS = Object.freeze(['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls']);

/**
 * Tool grants in the spelling Pi itself uses.
 *
 * Pi registers builtins in lowercase (`read`, `grep`, `find`, `ls`) and selects MCP
 * tools as `mcp:server/tool`. pi-subagents treats `tools` as a strict allowlist and
 * rejects the launch when a listed name does not resolve, so the `mcp__server__tool`
 * form the other clients use would fail every Pi child.
 */
function buildPiSubagentToolGrants(agent = null) {
  const { isReadOnlyAgent } = require('../agent_file_safety');
  const readOnly = isReadOnlyAgent(agent);
  const { GENIN_BLOCKED_TOOLS } = readOnly
    ? require('../mcp/genin_guard')
    : { GENIN_BLOCKED_TOOLS: [] };
  const blockedMcp = new Set(GENIN_BLOCKED_TOOLS);

  const konoha = (deployUtils.KONOHA_CANONICAL_TOOLS || [])
    .filter((t) => !readOnly || !blockedMcp.has(t))
    .map((t) => `mcp:konoha/${t}`);
  const aislopSource = readOnly ? READONLY_AISLOP_TOOLS : SUBAGENT_SAFE_MCP_GRANTS.aislop;
  const aislop = aislopSource.map((t) => `mcp:aislop/${t}`);

  return [...konoha, ...aislop, ...(readOnly ? PI_READONLY_BUILTINS : PI_WRITE_BUILTINS)];
}

function buildCommandCodeTools(agent = null) {
  const { isReadOnlyAgent, isRouterAgent } = require('../agent_file_safety');
  const readOnly = isReadOnlyAgent(agent);
  const { GENIN_BLOCKED_TOOLS } = readOnly
    ? require('../mcp/genin_guard')
    : { GENIN_BLOCKED_TOOLS: [] };
  const blockedMcp = new Set(GENIN_BLOCKED_TOOLS);

  const konoha = (deployUtils.KONOHA_CANONICAL_TOOLS || [])
    .filter((t) => !readOnly || !blockedMcp.has(t))
    .map((t) => `mcp__konoha__${t}`);
  const aislopSource = readOnly ? READONLY_AISLOP_TOOLS : SUBAGENT_SAFE_MCP_GRANTS.aislop;
  const aislop = aislopSource.map((t) => `mcp__aislop__${t}`);

  const builtins = readOnly
    ? [...COMMANDCODE_READONLY_BUILTINS]
    : [
        ...COMMANDCODE_READONLY_BUILTINS,
        ...COMMANDCODE_WRITE_BUILTINS,
        ...(isRouterAgent(agent) ? ['Task'] : [])
      ];

  return [...konoha, ...aislop, ...builtins];
}

function isWildcardGrant(grant) {
  if (typeof grant !== 'string') return true;
  const g = grant.trim();
  if (g === '' || g === '*') return true;
  // `mcp__konoha__*` style prefixes, `*`, `Bash(*)`, `command(*)`, `mcp(*)`
  return g.endsWith('*') || g.includes('(*)') || /^[A-Za-z_]+\s*\(\s*\*\s*\)$/.test(g);
}

/** Throws if any grant would widen approval to a wildcard. */
function assertNoWildcardGrants(grants, label = 'grants') {
  const offenders = (grants || []).filter(isWildcardGrant);
  if (offenders.length > 0) {
    throw new Error(`${label} contains wildcard approval grant(s): ${offenders.join(', ')}`);
  }
  return true;
}

function readMcpHealth(config, key = 'mcpServers') {
  const block = config[key] || config.mcp || {};
  return {
    konoha: !!block['konoha'],
    aislop: !!block.aislop,
    skillsDb: !!block['konoha']
  };
}

function removeKonohaFromMcpBlock(block) {
  if (!block) return false;
  let updated = false;
  for (const name of [...KONOHA_MCP_NAMES, ...LEGACY_MCP_NAMES]) {
    if (block[name]) {
      delete block[name];
      updated = true;
    }
  }
  return updated;
}

module.exports = {
  KONOHA_MCP_NAMES,
  SERVER_PATH,
  FILE_TOOLS_MCP_PATH,
  CLAUDE_JSON,
  CLAUDE_SETTINGS,
  COMMANDCODE_JSON,
  HOME,
  isClaudeCodeInstalled,
  isCommandCodeInstalled,
  validateAgentName,
  resolveRtkRuleTemplate,
  initRtkHook,
  resolveAislopMcpBinary,
  resolveAislopMcpConfig,
  buildStdioMcpServers,
  mergeJsonFile,
  mergeMcpServersBlock,
  backupFile,
  buildClientToolGrants,
  buildBareToolGrants,
  buildPiSubagentToolGrants,
  PI_READONLY_BUILTINS,
  MAIN_AGENT_BUILTIN_TOOLS,
  SUBAGENT_SAFE_MCP_GRANTS,
  getKonohaMappedTools,
  buildSubagentToolGrants,
  buildCommandCodeTools,
  isWildcardGrant,
  assertNoWildcardGrants,
  readMcpHealth,
  removeKonohaFromMcpBlock
};
