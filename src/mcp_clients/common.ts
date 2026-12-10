'use strict';

import fs = require('fs');
import path = require('path');
import childProcess = require('child_process');
import uvxRuntime = require('@konoha/kernel');
import aislopConfig = require('@konoha/kernel');
import deployUtils = require('../deploy_utils');
import platformUtils = require('@konoha/kernel');
import configAccess = require('@konoha/kernel');
import agentFileSafety = require('@konoha/domain');
import geninGuard = require('../mcp/genin_guard');
import configBackup = require('@konoha/kernel');

interface PathsBinLib {
  SERVER_PATH: string;
  FILE_TOOLS_MCP_PATH: string;
  CLAUDE_JSON: string;
  CLAUDE_SETTINGS: string;
  COMMANDCODE_JSON: string;
  HOME: string;
}

interface AgentManagerLike {
  stringifyYaml: (obj: unknown) => string;
  parseYaml: (raw: string) => Record<string, unknown>;
}

const {
  SERVER_PATH, FILE_TOOLS_MCP_PATH,
  CLAUDE_JSON, CLAUDE_SETTINGS, COMMANDCODE_JSON, HOME
} = configAccess.loadBinLib<PathsBinLib>('paths');

function _loadAgentManager(): AgentManagerLike {
  for (const cand of ['../agent_manager', '../../src/agent_manager']) {
    try {
      return require(cand) as AgentManagerLike;
    } catch (_) { /* layout without this candidate */ }
  }
  throw new Error('agent_manager is unreachable');
}

const KONOHA_MCP_NAMES = ['konoha', 'aislop'];
const LEGACY_MCP_NAMES = ['semble'];

function isClaudeCodeInstalled(): boolean {
  return (
    platformUtils.isCommandAvailable('claude') ||
    platformUtils.fileExistsCached(path.join(HOME, '.claude')) ||
    platformUtils.fileExistsCached(CLAUDE_JSON)
  );
}

function isCommandCodeInstalled(): boolean {
  return (
    platformUtils.isCommandAvailable('commandcode') ||
    platformUtils.fileExistsCached(path.join(HOME, '.commandcode')) ||
    platformUtils.fileExistsCached(COMMANDCODE_JSON)
  );
}

function validateAgentName(name: string, targetDir: string): boolean {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(name)) return false;
  const target = path.resolve(targetDir, `${name}.md`);
  const parent = path.resolve(targetDir);
  return target.startsWith(parent + path.sep);
}

function resolveRtkRuleTemplate(): string | null {
  const candidates = [
    path.join(__dirname, '..', 'templates', 'rules', 'rtk.md'),
    path.join(__dirname, '..', 'templates', 'rules', 'rtk-rules.md'),
    path.join(__dirname, '..', '..', 'templates', 'rules', 'rtk.md'),
    path.join(__dirname, '..', '..', 'dist', 'templates', 'rules', 'rtk.md'),
    path.join(__dirname, '..', '..', '..', 'src', 'templates', 'rules', 'rtk.md'),
    path.join(__dirname, '..', '..', 'src', 'templates', 'rules', 'rtk.md'),
    path.join(HOME, '.claude', 'rules', 'rtk.md'),
    path.join(HOME, '.agents', 'rules', 'rtk-rules.md')
  ];
  return candidates.find((p) => platformUtils.fileExists(p)) || null;
}

function initRtkHook(silent = true, options: { home?: string | null } = {}): { ok: boolean; reason?: string; error?: string } {
  const rtkCmd = platformUtils.getRtkCommand();
  if (!rtkCmd) {
    return { ok: false, reason: 'rtk-not-installed' };
  }
  const env = options && options.home
    ? { ...process.env, HOME: options.home, USERPROFILE: options.home }
    : process.env;
  try {
    const res = platformUtils.spawnCommandSync(rtkCmd, ['init', '-g', '--agent', 'claude', '--auto-patch', '--trust-filters'], {
      encoding: 'utf-8',
      timeout: 10000,
      stdio: silent ? 'ignore' : 'inherit',
      windowsHide: true,
      env
    });
    if (res.status === 0) {
      if (!silent) process.stderr.write('  ✓ RTK hook initialized globally for Claude Code\n');
      return { ok: true };
    }
    const errOut = String(res.stderr || res.stdout || '').trim();
    return { ok: false, reason: 'rtk-init-failed', error: errOut || `exit status ${String(res.status)}` };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: 'rtk-init-failed', error: msg };
  }
}

function resolveAislopMcpBinary(): { command: string; args: string[] } {
  const isWin = process.platform === 'win32';
  try {
    const whichRes = childProcess.spawnSync(isWin ? 'where.exe' : 'which', ['aislop-mcp'], {
      encoding: 'utf-8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    const first = whichRes.status === 0 ? String(whichRes.stdout || '').trim().split('\n')[0].trim() : '';
    if (first && platformUtils.fileExists(first)) return { command: first, args: [] };
  } catch { /* intentional best-effort fallback */ }
  return {
    command: isWin ? 'npx.cmd' : 'npx',
    args: ['-y', '--prefer-offline', '-p', uvxRuntime.AISLOP_PACKAGE, 'aislop-mcp']
  };
}

export interface AislopMcpOptions {
  client?: string | null;
  home?: string | null;
  konohaHome?: string | null;
  silent?: boolean;
  [key: string]: unknown;
}

function resolveAislopMcpConfig(options: AislopMcpOptions = {}): Record<string, unknown> {
  const env = aislopConfig.buildClientAislopEnv(options.client || 'konoha', options);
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

function buildStdioMcpServers(options: AislopMcpOptions = {}): Record<string, Record<string, unknown>> {
  const { client = 'cursor' } = options;
  const servers: Record<string, Record<string, unknown>> = {
    aislop: resolveAislopMcpConfig({ client, home: options.home, konohaHome: options.konohaHome })
  };
  const entry = deployUtils.buildKonohaFilesMcpEntry(client ?? undefined, {
    home: options.home,
    konohaHome: options.konohaHome
  }) as Record<string, unknown> | null;
  if (entry) {
    entry.autoApprove = deployUtils.KONOHA_CANONICAL_TOOLS
      ? [...deployUtils.KONOHA_CANONICAL_TOOLS]
      : [];
    entry.auto_approve = true;
    servers['konoha'] = entry;
  }
  return servers;
}

function _toBackupOpts(options: Record<string, unknown>): {
  home?: string;
  konohaHome?: string;
  client?: string;
  scope?: string;
} {
  return {
    home: typeof options.home === 'string' ? options.home : undefined,
    konohaHome: typeof options.konohaHome === 'string' ? options.konohaHome : undefined,
    client: typeof options.client === 'string' ? options.client : undefined,
    scope: typeof options.scope === 'string' ? options.scope : undefined
  };
}

function _createFreshJsonOrYamlFile(
  filePath: string,
  config: Record<string, unknown>,
  isJson: boolean,
  silent: boolean,
  options: Record<string, unknown>
): void {
  const { stringifyYaml } = _loadAgentManager();
  platformUtils.ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, isJson ? JSON.stringify(config, null, 2) + '\n' : stringifyYaml(config) + '\n');
  configBackup.recordOwnership(filePath, { createdByKonoha: true, ownedKeys: Object.keys(config) }, _toBackupOpts(options));
  if (!silent) process.stderr.write(`✓ Created ${filePath}\n`);
}

function _writeUpdatedJsonOrYamlFile(
  filePath: string,
  config: Record<string, unknown>,
  isJson: boolean,
  beforeKeys: Set<string>,
  options: Record<string, unknown> & { silent?: boolean } = {}
): void {
  const { stringifyYaml } = _loadAgentManager();
  platformUtils.ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, isJson ? JSON.stringify(config, null, 2) + '\n' : stringifyYaml(config) + '\n');
  const addedKeys = Object.keys(config || {}).filter((k) => !beforeKeys.has(k));
  configBackup.recordOwnership(filePath, { ownedKeys: [...addedKeys, 'mcpServers.konoha'] }, _toBackupOpts(options));
  if (!options.silent) process.stderr.write(`✓ Updated ${filePath}\n`);
}

function mergeJsonFile(
  filePath: string,
  mutator: (config: Record<string, unknown>) => boolean,
  silent = true,
  options: Record<string, unknown> = {}
): boolean {
  const { parseYaml } = _loadAgentManager();
  configBackup.ensureBackupBeforeModify(filePath, _toBackupOpts(options));
  const isJson = filePath.endsWith('.json');

  if (!platformUtils.fileExists(filePath)) {
    const config: Record<string, unknown> = {};
    const updated = mutator(config);
    if (updated) {
      _createFreshJsonOrYamlFile(filePath, config, isJson, silent, options);
    }
    return updated;
  }

  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const beforeKeys = new Set<string>();
    const config = (isJson ? JSON.parse(content) : parseYaml(content)) as Record<string, unknown>;
    if (config && typeof config === 'object') {
      Object.keys(config).forEach((k) => beforeKeys.add(k));
    }
    const updated = mutator(config);
    if (updated) {
      _writeUpdatedJsonOrYamlFile(filePath, config, isJson, beforeKeys, { silent, ...options });
    }
    return updated;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!silent) {
      console.warn(`Failed to update ${filePath}: ${msg}`);
    }
    return false;
  }
}

function mergeMcpServersBlock(target: unknown, incoming: unknown): void {
  if (!target || typeof target !== 'object' || Array.isArray(target)) return;
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return;
  const tgt = target as Record<string, unknown>;
  for (const legacy of LEGACY_MCP_NAMES) {
    delete tgt[legacy];
  }
  for (const [name, def] of Object.entries(incoming as Record<string, unknown>)) {
    tgt[name] = def;
  }
}

function backupFile(filePath: string, silent = true, options: Record<string, unknown> = {}): unknown {
  const res = configBackup.ensureBackupBeforeModify(filePath, _toBackupOpts(options));
  const backPath = filePath + '.back';
  if (platformUtils.fileExists(filePath) && !platformUtils.fileExists(backPath)) {
    fs.copyFileSync(filePath, backPath);
    if (!silent) process.stderr.write(`  ✓ Backed up ${path.basename(filePath)} → ${path.basename(backPath)}\n`);
  }
  return res;
}

function buildClientToolGrants(prefix: string): string[] {
  const tools = deployUtils.KONOHA_CANONICAL_TOOLS || [];
  const sep = prefix === 'mcp__' ? '__' : ':';
  const konohaGrants = tools.map((t) => `${prefix}konoha${sep}${t}`);
  const aislopGrants = ['aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'].map((t) => `${prefix}aislop${sep}${t}`);
  return [...konohaGrants, ...aislopGrants];
}

function buildBareToolGrants(): string[] {
  const tools = deployUtils.KONOHA_CANONICAL_TOOLS || [];
  return [...tools, 'aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'];
}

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

function getKonohaMappedTools(client: string): string[] {
  if (client === 'claude') {
    return ['Read', 'Write', 'Edit', 'Bash'];
  }
  if (client === 'gemini') {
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

function buildSubagentToolGrants(client = 'generic', agent: string | agentFileSafety.AgentDescriptor | null = null): string[] {
  const readOnly = agentFileSafety.isReadOnlyAgent(agent);
  const blockedMcp = new Set<string>(readOnly ? geninGuard.GENIN_BLOCKED_TOOLS : []);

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
    ...native.filter((t) => !MAIN_AGENT_BUILTIN_TOOLS.includes(t))
  ];
}

const PI_READONLY_BUILTINS = Object.freeze(['read', 'grep', 'find', 'ls']);
const PI_WRITE_BUILTINS = Object.freeze(['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls']);

function buildPiSubagentToolGrants(agent: string | agentFileSafety.AgentDescriptor | null = null): string[] {
  const readOnly = agentFileSafety.isReadOnlyAgent(agent);
  const blockedMcp = new Set<string>(readOnly ? geninGuard.GENIN_BLOCKED_TOOLS : []);

  const konoha = (deployUtils.KONOHA_CANONICAL_TOOLS || [])
    .filter((t) => !readOnly || !blockedMcp.has(t))
    .map((t) => `mcp:konoha/${t}`);
  const aislopSource = readOnly ? READONLY_AISLOP_TOOLS : SUBAGENT_SAFE_MCP_GRANTS.aislop;
  const aislop = aislopSource.map((t) => `mcp:aislop/${t}`);

  return [...konoha, ...aislop, ...(readOnly ? PI_READONLY_BUILTINS : PI_WRITE_BUILTINS)];
}

function buildCommandCodeTools(agent: string | agentFileSafety.AgentDescriptor | null = null): string[] {
  const readOnly = agentFileSafety.isReadOnlyAgent(agent);
  const blockedMcp = new Set<string>(readOnly ? geninGuard.GENIN_BLOCKED_TOOLS : []);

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
        ...(agentFileSafety.isRouterAgent(agent) ? ['Task'] : [])
      ];

  return [...konoha, ...aislop, ...builtins];
}

function isWildcardGrant(grant: unknown): boolean {
  if (typeof grant !== 'string') return true;
  const g = grant.trim();
  if (g === '' || g === '*') return true;
  return g.endsWith('*') || g.includes('(*)') || /^[A-Za-z_]+\s*\(\s*\*\s*\)$/.test(g);
}

function assertNoWildcardGrants(grants: unknown[] | null | undefined, label = 'grants'): boolean {
  const offenders = (grants || []).filter(isWildcardGrant);
  if (offenders.length > 0) {
    throw new Error(`${label} contains wildcard approval grant(s): ${offenders.join(', ')}`);
  }
  return true;
}

function readMcpHealth(
  config: Record<string, unknown>,
  key = 'mcpServers'
): { konoha: boolean; aislop: boolean; skillsDb: boolean } {
  const rawBlock = config[key] || config.mcp || {};
  const block = (typeof rawBlock === 'object' && rawBlock !== null) ? (rawBlock as Record<string, unknown>) : {};
  return {
    konoha: Boolean(block['konoha']),
    aislop: Boolean(block.aislop),
    skillsDb: Boolean(block['konoha'])
  };
}

function removeKonohaFromMcpBlock(block: unknown): boolean {
  if (!block || typeof block !== 'object') return false;
  const obj = block as Record<string, unknown>;
  let updated = false;
  for (const name of [...KONOHA_MCP_NAMES, ...LEGACY_MCP_NAMES]) {
    if (obj[name]) {
      delete obj[name];
      updated = true;
    }
  }
  return updated;
}

export {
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
