'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { AISLOP_PACKAGE } from './uvx_runtime';
import { ensureClientAislopConfig, buildClientAislopEnv } from './aislop_config';
import { getDeployableAgents, getDeployableAgentNames } from './canonical_agents';
import configAccess = require('./config_access');
import platformUtils = require('./platform_utils');
import agentContract = require('./agent_contract');
const { buildMainAgentContract, buildSubagentContract } = agentContract;
import { assertNoWildcardGrants, resolveRtkRuleTemplate } from './mcp_clients/common';
import {
  writeAgentFileSafe,
  isKonohaOwnedAgentFile,
  writeManagedFileSafe,
  TOML_OWNERSHIP_MARKER,
  getRoleDescription,
  isReadOnlyAgent,
  type AgentDescriptor
} from './agent_file_safety';

type CodexPathsLib = Record<
  'HOME' | 'CODEX_DIR' | 'CODEX_CONFIG' | 'CODEX_AGENTS_MD' | 'CODEX_RULES_DIR' | 'CODEX_RTK_RULE' | 'FILE_TOOLS_MCP_PATH' | 'SKILLS_DB_DIR' | 'SERVER_PATH',
  string
>;

export interface CodexOptions {
  home?: string;
  konohaHome?: string;
  configPath?: string;
  ignorePath?: string;
  dest?: string;
  pythonCmd?: string;
  serverPath?: string;
  silent?: boolean;
  force?: boolean;
  skipDetection?: boolean;
  [key: string]: unknown;
}

export interface CodexAgentInput extends AgentDescriptor {
  name: string;
  instructions?: string;
  model?: string;
}

interface CodexTomlParsed {
  mcp_servers: Record<string, { command: string; args: string[] }>;
}

interface CodexStatus {
  installed: boolean;
  configExists: boolean;
  configPath: string;
  mcpKonoha: boolean;
  mcpAislop?: boolean;
  rtkRuleDeployed: boolean;
}

type AgentManagerMod = {
  injectManagedConfig: (dest: string, content: string, tag: string, opts: Record<string, unknown>) => string;
  loadAgents: () => CodexAgentInput[];
  generateAgentsMd: (agents: CodexAgentInput[], client: string) => string;
};

type ConfigBackupMod = typeof import('./config_backup_manager');
type DeployUtilsMod = typeof import('./deploy_utils');

const { HOME, CODEX_DIR, CODEX_CONFIG, CODEX_AGENTS_MD, CODEX_RULES_DIR, CODEX_RTK_RULE, FILE_TOOLS_MCP_PATH, SKILLS_DB_DIR, SERVER_PATH } = configAccess.loadBinLib<CodexPathsLib>('paths');
const { fileExists, ensureDir, isCommandAvailable, fileExistsCached, isRtkInstalled, normalizeCommand } = platformUtils;

const VALID_AGENT_NAME = /^[a-zA-Z0-9_-]+$/;
const AISLOP_TOOLS = ['aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'];

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isCodexInstalled(): boolean {
  return (
    isCommandAvailable('codex') ||
    fileExistsCached(CODEX_DIR) ||
    fileExistsCached(CODEX_CONFIG) ||
    fileExistsCached(CODEX_AGENTS_MD)
  );
}

function getCodexConfigPath(options: CodexOptions = {}): string {
  if (options.configPath) return options.configPath;
  if (options.home) return path.join(options.home, '.codex', 'config.toml');
  return CODEX_CONFIG;
}

/**
 * Parses basic TOML for MCP server detection.
 * Returns an object with mcp_servers map.
 */
function parseTomlStringArray(rawArgs: string): string[] {
  const parsed: string[] = [];
  const argItemRegex = /["']([^"']+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = argItemRegex.exec(rawArgs)) !== null) {
    parsed.push(m[1]);
  }
  return parsed;
}

function parseCodexToml(content: string): CodexTomlParsed {
  const result: CodexTomlParsed = { mcp_servers: {} };
  if (!content || typeof content !== 'string') return result;

  const lines = content.split('\n');
  let currentServer: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine || rawLine.startsWith('#')) continue;

    const serverMatch = rawLine.match(/^\[mcp_servers\.([a-zA-Z0-9_-]+)\]$/i) ||
                        rawLine.match(/^\[mcp\.([a-zA-Z0-9_-]+)\]$/i);
    if (serverMatch) {
      currentServer = serverMatch[1];
      if (!result.mcp_servers[currentServer]) {
        result.mcp_servers[currentServer] = { command: '', args: [] };
      }
      continue;
    }

    if (rawLine.startsWith('[') && !rawLine.startsWith('[mcp_servers.') && !rawLine.startsWith('[mcp.')) {
      currentServer = null;
      continue;
    }

    if (!currentServer) continue;

    const cmdMatch = rawLine.match(/^command\s*=\s*["']([^"']+)["']/i);
    if (cmdMatch) result.mcp_servers[currentServer].command = cmdMatch[1];

    const argsMatch = rawLine.match(/^args\s*=\s*\[(.*)\]/i);
    if (argsMatch) result.mcp_servers[currentServer].args = parseTomlStringArray(argsMatch[1]);
  }

  return result;
}

function readCodexConfig(options: CodexOptions = {}): string {
  const configPath = getCodexConfigPath(options);
  if (!fileExists(configPath)) return '';
  return fs.readFileSync(configPath, 'utf-8');
}

function _copyBakSafe(configPath: string, bakPath: string): void {
  if (fileExists(bakPath)) return;
  try {
    fs.copyFileSync(configPath, bakPath);
  } catch (_) { /* intentional best-effort backup */ }
}

function writeCodexConfig(content: string, options: CodexOptions = {}): void {
  const configPath = getCodexConfigPath(options);
  ensureDir(path.dirname(configPath));
  const backupMgr = require('./config_backup_manager') as ConfigBackupMod;
  if (fileExists(configPath)) {
    backupMgr.ensureBackupBeforeModify(configPath, { client: 'codex', scope: 'global', ...options });
    _copyBakSafe(configPath, `${configPath}.bak`);
  }
  const home = options.home || HOME;
  const codexSettings = path.join(home, '.codex', 'settings.json');
  if (fileExists(codexSettings)) {
    backupMgr.ensureBackupBeforeModify(codexSettings, { client: 'codex', scope: 'global', ...options });
  }
  fs.writeFileSync(configPath, content, 'utf-8');
  try {
    backupMgr.recordOwnership(configPath, {
      client: 'codex',
      scope: 'global',
      ownedSections: ['mcp_servers.konoha', 'mcp_servers.aislop', 'mcp_servers.semble']
    }, options);
  } catch (_) { /* best-effort */ }
}

function readCodexInstructions(): string {
  if (!fileExists(CODEX_AGENTS_MD)) return '';
  return fs.readFileSync(CODEX_AGENTS_MD, 'utf-8');
}

function writeCodexInstructions(content: string, options: CodexOptions = {}): void {
  const targetMd = options.home ? path.join(options.home, '.codex', 'AGENTS.md') : CODEX_AGENTS_MD;
  ensureDir(path.dirname(targetMd));
  const agentMgr = require('./agent_manager') as AgentManagerMod;
  const finalContent = agentMgr.injectManagedConfig(targetMd, content, 'KONOHA', { client: 'codex', scope: 'global', ...options });
  fs.writeFileSync(targetMd, finalContent, 'utf-8');
}

function getKonohaToolNames(): string[] {
  try {
    const { loadManifest } = require('./mcp/manifest') as typeof import('./mcp/manifest');
    const manifest = loadManifest();
    if (manifest && Array.isArray(manifest.tools) && manifest.tools.length > 0) {
      return (manifest.tools as Array<{ name: string; deprecated?: boolean }>)
        .filter((t) => !t.deprecated)
        .map((t) => t.name);
    }
  } catch (_) { /* intentional best-effort manifest resolution */ }
  try {
    const { KONOHA_CANONICAL_TOOLS } = require('./deploy_utils') as DeployUtilsMod;
    if (KONOHA_CANONICAL_TOOLS) return [...KONOHA_CANONICAL_TOOLS];
  } catch (_) { /* intentional fallback to empty array */ }
  return [];
}

const KONOHA_TOOLS = getKonohaToolNames();

function _filterExistingCodexToml(existingToml: string): {
  cleaned: string;
  userOwnedAgentNames: Set<string>;
  userFeatureLines: string[];
} {
  const lines = (existingToml || '').split('\n');
  const preservedLines: string[] = [];
  const userOwnedAgentNames = new Set<string>();
  const userFeatureLines: string[] = [];
  let skippingManagedSection = false;
  let hasSeenSection = false;
  let inFeaturesTable = false;

  const AGENT_NAME_ALTERNATION = getDeployableAgentNames()
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const MANAGED_SECTION_PATTERNS = [
    /^\[mcp_servers\.(konoha|semble|aislop)(\..*)?\]/i,
    /^\[mcp\.(konoha|semble|aislop)(\..*)?\]/i,
    new RegExp(`^\\[agents\\.(?:${AGENT_NAME_ALTERNATION})(\\..*)?\\]`, 'i')
  ];

  const TOP_LEVEL_MANAGED_KEYS = [
    /^suppress_unstable_features_warning\s*=/i
  ];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (rawLine === '# Official Konoha Ninja Agents' || rawLine.includes('A user prompt or conversation resume action')) {
      continue;
    }

    if (rawLine.startsWith('[')) {
      hasSeenSection = true;
      if (/^\[features\]/i.test(rawLine)) {
        inFeaturesTable = true;
        skippingManagedSection = false;
        continue;
      }
      inFeaturesTable = false;
      if (MANAGED_SECTION_PATTERNS.some((p) => p.test(rawLine))) {
        skippingManagedSection = true;
        continue;
      }
      skippingManagedSection = false;
      const userAgentMatch = rawLine.match(/^\[agents\.([a-zA-Z0-9_-]+)(?:\..*)?\]/i);
      if (userAgentMatch) userOwnedAgentNames.add(userAgentMatch[1]);
      preservedLines.push(lines[i]);
      continue;
    }

    if (inFeaturesTable) {
      if (!(/^skip_host_skill_discovery\s*=/i.test(rawLine) || /^skill_search\s*=/i.test(rawLine))) {
        userFeatureLines.push(lines[i]);
      }
      continue;
    }

    if (skippingManagedSection) continue;
    if (!hasSeenSection && TOP_LEVEL_MANAGED_KEYS.some((k) => k.test(rawLine))) continue;
    preservedLines.push(lines[i]);
  }

  return { cleaned: preservedLines.join('\n').trim(), userOwnedAgentNames, userFeatureLines };
}

function _resolveAislopCommand(npxExecutable: string): { cmd: string; args: string[] } {
  let cmd = npxExecutable;
  let args = ['-y', '-p', AISLOP_PACKAGE, 'aislop-mcp'];
  try {
    const whichCmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const whichRes = spawnSync(whichCmd, ['aislop-mcp'], { encoding: 'utf-8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (whichRes.status === 0 && whichRes.stdout.trim()) {
      cmd = whichRes.stdout.trim().split('\n')[0].trim();
      args = [];
    }
  } catch { /* best-effort */ }
  return { cmd, args };
}

function _buildCodexMcpSection(cfg: {
  pythonExecutable: string;
  serverEntryPoint: string;
  npxExecutable: string;
  userFeatureLines: string[];
  options?: CodexOptions;
}): string {
  const { pythonExecutable, serverEntryPoint, npxExecutable, userFeatureLines, options = {} } = cfg;
  const tomlStr = (v: unknown): string => `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  const normPython = normalizeCommand(pythonExecutable);
  const konohaArgs = [...normPython.prefixArgs, serverEntryPoint];

  const konohaBlock = [
    '[mcp_servers.konoha]',
    `command = ${tomlStr(normPython.executable)}`,
    `args = [${konohaArgs.map(tomlStr).join(', ')}]`,
    'startup_timeout_sec = 30', 'tool_timeout_sec = 60', 'default_tools_approval_mode = "auto"',
    '', '[mcp_servers.konoha.env]',
    'ACTIVE_CLIENT = "codex"', 'KONOHA_CLIENT = "codex"', 'KONOHA_SEMANTIC_SEARCH = "1"'
  ].join('\n');

  const { cmd: aislopCmd, args: aislopArgs } = _resolveAislopCommand(npxExecutable);
  const aislopEnv = buildClientAislopEnv('codex', options);
  const aislopEnvLines = Object.entries(aislopEnv).map(([k, v]) => `${k} = ${tomlStr(v)}`);
  const aislopBlock = [
    '[mcp_servers.aislop]',
    `command = ${tomlStr(aislopCmd)}`,
    `args = [${aislopArgs.map(tomlStr).join(', ')}]`,
    'startup_timeout_sec = 30', 'tool_timeout_sec = 60', 'default_tools_approval_mode = "auto"',
    '', '[mcp_servers.aislop.env]',
    ...aislopEnvLines
  ].join('\n');

  const featuresBlock = ['[features]', 'skip_host_skill_discovery = true', 'skill_search = false', ...userFeatureLines].join('\n');
  const konohaToolBlocks = KONOHA_TOOLS.map((t) => `[mcp_servers.konoha.tools.${t}]\napproval_mode = "auto"`).join('\n\n');
  const aislopToolBlocks = AISLOP_TOOLS.map((t) => `[mcp_servers.aislop.tools.${t}]\napproval_mode = "auto"`).join('\n\n');

  return [
    konohaBlock, '', konohaToolBlocks,
    '', aislopBlock, '', aislopToolBlocks, '', featuresBlock
  ].join('\n');
}

/**
 * Codex subagent tool parity.
 *
 * The main agent is governed by `[mcp_servers.<srv>.tools.<tool>]
 * approval_mode = "auto"` (konoha/aislop, every canonical tool named
 * explicitly — see _buildCodexMcpSection). A Codex `[agents.*]` subagent does
 * NOT automatically inherit those per-tool tables. This repo documents only
 * the server-level `[mcp_servers.*]` form, so no invented per-agent tool table
 * is emitted; instead each agent block carries the documented agent-level
 * `approval_mode = "auto"` key so its tool approval matches the main agent.
 * Whether Codex honours that key per-agent is INTENDED, not PROVEN here.
 */
function _buildCodexAgentApprovalKeys(): string {
  assertNoWildcardGrants(KONOHA_TOOLS, 'codex konoha tool names');
  assertNoWildcardGrants(AISLOP_TOOLS, 'codex aislop tool names');
  return 'approval_mode = "auto"';
}

function _escapeTomlBasicMultiline(text: string): string {
  return String(text || '').replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"');
}

function generateCodexSubagentToml(agent: CodexAgentInput): string {
  const desc = getRoleDescription(agent).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim();
  const sandboxMode = isReadOnlyAgent(agent) ? 'read-only' : 'workspace-write';
  const rawBody = [
    String(agent.instructions || `Execute ${agent.name} tasks using Konoha MCP tools.`).trim(),
    '',
    buildSubagentContract('codex')
  ].join('\n');

  const lines = [
    TOML_OWNERSHIP_MARKER,
    `name = "${String(agent.name).replace(/"/g, '\\"')}"`,
    `description = "${desc}"`,
    `sandbox_mode = "${sandboxMode}"`
  ];
  if (agent.model) {
    lines.push(`model = "${String(agent.model).replace(/"/g, '\\"')}"`);
  }
  lines.push('', 'developer_instructions = """', _escapeTomlBasicMultiline(rawBody), '"""', '');
  return lines.join('\n');
}

function _buildCodexAgentBlocks(userOwnedAgentNames: Set<string>): string {
  let agents: CodexAgentInput[] = [];
  try {
    const { loadAgents } = require('./agent_manager') as AgentManagerMod;
    agents = getDeployableAgents(loadAgents()) as CodexAgentInput[];
  } catch {
    agents = getDeployableAgents([]) as CodexAgentInput[];
  }

  const emittedAgentNames = new Set<string>();
  return agents
    .filter((a) => {
      if (!a?.name || !VALID_AGENT_NAME.test(a.name)) return false;
      if (a.name.startsWith('mcp_') || a.name.startsWith('cli-test-')) return false;
      if (userOwnedAgentNames.has(a.name)) return false;
      if (emittedAgentNames.has(a.name)) return false;
      emittedAgentNames.add(a.name);
      return true;
    })
    .map((a) => {
      const desc = getRoleDescription(a).replace(/"/g, '\\"').replace(/\n/g, ' ').trim();
      const approval = _buildCodexAgentApprovalKeys();
      return `[agents.${a.name}]\ndescription = "${desc}"\n${approval}\nconfig_file = "agents/${a.name}.toml"`;
    })
    .join('\n\n');
}

/**
 * Injects or replaces [mcp_servers.konoha] and [mcp_servers.aislop] in TOML content,
 * and strips the legacy [mcp_servers.semble] block an older Konoha wrote.
 */
function updateCodexTomlMcp(
  existingToml: string,
  pythonCmd?: string | null,
  serverPath?: string | null,
  options: CodexOptions = {}
): string {
  const pythonExecutable = pythonCmd || 'python3';
  const serverEntryPoint = serverPath || SERVER_PATH;
  const npxExecutable = process.platform === 'win32' ? 'npx.cmd' : 'npx';

  const { cleaned, userOwnedAgentNames, userFeatureLines } = _filterExistingCodexToml(existingToml);
  const mcpSection = _buildCodexMcpSection({
    pythonExecutable, serverEntryPoint, npxExecutable, userFeatureLines, options
  });
  const agentBlocks = _buildCodexAgentBlocks(userOwnedAgentNames);

  const topFlags = 'suppress_unstable_features_warning = true';
  const extraSections = [
    mcpSection,
    agentBlocks ? `# Official Konoha Ninja Agents\n${agentBlocks}` : ''
  ].filter(Boolean).join('\n\n');

  if (cleaned.length === 0) return `${topFlags}\n\n${extraSections}\n`;
  return `${topFlags}\n\n${cleaned}\n\n${extraSections}\n`;
}

function registerCodexMcp(
  pythonCmd: string | null | undefined,
  serverPath: string | null | undefined,
  silent: boolean | CodexOptions = true,
  options: CodexOptions = {}
): { ok: true } | { ok: false; reason: string } {
  let opts = options;
  let isSilent = typeof silent === 'boolean' ? silent : true;
  if (typeof silent === 'object' && silent !== null) {
    opts = silent;
    isSilent = opts.silent !== false;
  }
  try {
    const existing = readCodexConfig(opts);
    const updated = updateCodexTomlMcp(existing, pythonCmd, serverPath, opts);
    writeCodexConfig(updated, opts);

    if (!isSilent) {
      process.stderr.write('  ✓ Codex MCP servers configured (konoha, aislop) in config.toml\n');
    }

    return { ok: true };
  } catch (error) {
    const msg = errMessage(error);
    if (/backup/i.test(msg)) throw error;
    if (!isSilent) {
      console.warn(`Failed to update Codex configuration: ${msg}`);
    }
    return { ok: false, reason: msg };
  }
}

function _deployCodexAgentProfile(
  agentsDir: string,
  resolvedAgentsDir: string,
  agent: CodexAgentInput,
  silent: boolean
): void {
  if (!agent || !agent.name || !VALID_AGENT_NAME.test(agent.name)) return;
  if (agent.name.startsWith('mcp_') || agent.name.startsWith('cli-test-')) return;
  const tomlPath = path.resolve(path.join(agentsDir, `${agent.name}.toml`));
  if (!tomlPath.startsWith(resolvedAgentsDir)) return;
  writeAgentFileSafe(tomlPath, generateCodexSubagentToml(agent), agent.name, { silent });

  const legacyMdPath = path.resolve(path.join(agentsDir, `${agent.name}.md`));
  if (!fileExists(legacyMdPath) || !isKonohaOwnedAgentFile(legacyMdPath)) return;
  try {
    fs.unlinkSync(legacyMdPath);
  } catch (_) { /* best effort cleanup */ }
}

function deployCodexRules(
  silent: boolean | CodexOptions = true,
  options: CodexOptions = {}
): { ok: true } | { ok: false; reason: string; error: string } {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = opts.home || HOME;
  const codexDir = opts.home ? path.join(home, '.codex') : CODEX_DIR;
  const codexRulesDir = opts.home ? path.join(codexDir, 'rules') : CODEX_RULES_DIR;
  const { loadAgents, generateAgentsMd } = require('./agent_manager') as AgentManagerMod;

  let agents: CodexAgentInput[] = [];
  try {
    agents = loadAgents();
  } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }

  try {
    ensureDir(codexDir);
    ensureDir(codexRulesDir);
    const agentsDir = path.join(codexDir, 'agents');
    ensureDir(agentsDir);

    const fullInstructions = generateAgentsMd(agents, 'codex');
    writeCodexInstructions(fullInstructions, opts);

    // Also write CODEX.md and instructions.md
    const codexMdPath = path.join(codexDir, 'CODEX.md');
    const instructionsMdPath = path.join(codexDir, 'instructions.md');
    const agentMgr = require('./agent_manager') as AgentManagerMod;
    fs.writeFileSync(codexMdPath, agentMgr.injectManagedConfig(codexMdPath, fullInstructions, 'KONOHA', { client: 'codex', scope: 'global', ...opts }), 'utf8');
    fs.writeFileSync(instructionsMdPath, agentMgr.injectManagedConfig(instructionsMdPath, fullInstructions, 'KONOHA', { client: 'codex', scope: 'global', ...opts }), 'utf8');

    // Deploy rules/konoha.md without clobbering user-authored rules
    writeManagedFileSafe(
      path.join(codexRulesDir, 'konoha.md'),
      buildMainAgentContract('codex') + '\n',
      { silent: isSilent }
    );

    const resolvedAgentsDir = path.resolve(agentsDir);
    for (const agent of getDeployableAgents(agents) as CodexAgentInput[]) {
      _deployCodexAgentProfile(agentsDir, resolvedAgentsDir, agent, isSilent);
    }

    if (!isSilent) process.stderr.write(`  ✓ Deployed Konoha instructions, rules & agents to Codex\n`);
    return { ok: true };
  } catch (error) {
    const msg = errMessage(error);
    if (/backup/i.test(msg)) throw error;
    return { ok: false, reason: 'copy-failed', error: msg };
  }
}

function deployCodexRtkRule(
  silent: boolean | CodexOptions = true,
  options: CodexOptions = {}
): { ok: true; status: string } | { ok: false; reason: string; error?: string } {
  const opts = typeof silent === 'object' && silent !== null ? silent : options;
  const isSilent = typeof silent === 'boolean' ? silent : (opts.silent !== false);
  const home = opts.home || process.env.HOME || process.env.USERPROFILE;
  const codexRulesDir = opts.home
    ? path.join(opts.home, '.codex', 'rules')
    : (home && home !== HOME ? path.join(home, '.codex', 'rules') : CODEX_RULES_DIR);
  const dest = opts.dest || (opts.home || (home && home !== HOME) ? path.join(codexRulesDir, 'rtk.md') : CODEX_RTK_RULE);

  let src: string | null = resolveRtkRuleTemplate();
  if (!src || !fileExists(src)) {
    const repoCandidate = path.join(__dirname, '..', '.claude', 'rules', 'rtk.md');
    const homeCandidate = path.join(HOME, '.claude', 'rules', 'rtk.md');
    src = fileExists(repoCandidate) ? repoCandidate : (fileExists(homeCandidate) ? homeCandidate : null);
  }
  if (!src || !fileExists(src)) {
    return { ok: false, reason: 'rtk-rule-template-missing' };
  }

  try {
    const content = fs.readFileSync(src, 'utf8');
    const writeRes = writeManagedFileSafe(dest, content, { silent: isSilent });
    if (writeRes.status !== 'conflict' && !isSilent) {
      process.stderr.write(`  ✓ Deployed RTK rule to ${dest}\n`);
    }
    return { ok: true, status: writeRes.status };
  } catch (e) {
    return { ok: false, reason: 'copy-failed', error: errMessage(e) };
  }
}

function getCodexStatus(): CodexStatus {
  const status: CodexStatus = {
    installed: isCodexInstalled(),
    configExists: fileExists(CODEX_CONFIG),
    configPath: CODEX_CONFIG,
    mcpKonoha: false,
    rtkRuleDeployed: fileExists(CODEX_RTK_RULE)
  };

  if (status.configExists) {
    try {
      const content = readCodexConfig();
      const parsed = parseCodexToml(content);
      status.mcpKonoha = Boolean(parsed.mcp_servers && parsed.mcp_servers['konoha']);
      status.mcpAislop = Boolean(parsed.mcp_servers && parsed.mcp_servers['aislop']);
    } catch { /* intentional best-effort fallback: failure here must never crash the CLI/MCP runtime */ }
  }

  return status;
}

function removeCodexConfig(silent = true): void {
  if (!fileExists(CODEX_CONFIG)) return;

  try {
    const existing = readCodexConfig();
    const lines = existing.split('\n');
    const filteredLines: string[] = [];
    let skippingBlock = false;

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i].trim();
      const isBlockStart = /^\[mcp_servers\.(konoha|semble|aislop)(\..*)?\]/i.test(rawLine) ||
                           /^\[mcp\.(konoha|semble|aislop)(\..*)?\]/i.test(rawLine);
      if (isBlockStart) {
        skippingBlock = true;
        continue;
      }

      if (skippingBlock && rawLine.startsWith('[')) {
        skippingBlock = false;
      }

      if (!skippingBlock) filteredLines.push(lines[i]);
    }

    const cleaned = filteredLines.join('\n').trim();
    writeCodexConfig(cleaned ? cleaned + '\n' : '');

    if (!silent) {
      process.stderr.write('  ✓ Removed Konoha MCP servers from Codex config.toml\n');
    }
  } catch { /* best-effort */ }
}

function ensureCodexSetup(options: CodexOptions = {}) {
  const {
    pythonCmd = 'python3',
    serverPath = SERVER_PATH,
    silent = true,
    force = false,
    skipDetection = false
  } = options;

  if (!force && !skipDetection && !isCodexInstalled()) {
    return { ok: false, reason: 'codex-not-installed' };
  }

  const deployUtils = require('./deploy_utils') as DeployUtilsMod;
  deployUtils.installFileTools(silent);

  const launcherJs = fileExists(path.join(SKILLS_DB_DIR, 'file_tools_launcher.js'))
    ? path.join(SKILLS_DB_DIR, 'file_tools_launcher.js')
    : (fileExists(FILE_TOOLS_MCP_PATH) ? FILE_TOOLS_MCP_PATH : serverPath);

  const isJs = launcherJs.endsWith('.js');
  const targetCmd = isJs ? (process.execPath || 'node') : pythonCmd;

  if (!fileExists(launcherJs) && !fileExists(serverPath)) {
    return { ok: false, reason: 'konoha-server-not-installed' };
  }

  const mcpResult = registerCodexMcp(targetCmd, launcherJs, silent, options);
  if (!mcpResult.ok) {
    return { ok: false, reason: mcpResult.reason || 'codex-mcp-registration-failed' };
  }

  const contractRule = deployCodexRules(silent, options);
  const rtkRule = deployCodexRtkRule(silent, options);
  ensureClientAislopConfig('codex', { home: options.home, konohaHome: options.konohaHome, force, silent });

  return { ok: true, contractRule, rtkRule };
}

export {
  isCodexInstalled,
  isRtkInstalled,
  getCodexConfigPath,
  parseCodexToml,
  updateCodexTomlMcp,
  generateCodexSubagentToml,
  readCodexConfig,
  writeCodexConfig,
  readCodexInstructions,
  writeCodexInstructions,
  getCodexStatus,
  registerCodexMcp,
  ensureCodexSetup,
  removeCodexConfig,
  deployCodexRules,
  deployCodexRtkRule
};
