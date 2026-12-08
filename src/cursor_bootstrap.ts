#!/usr/bin/env node
/**
 * Cursor sessionStart hook — silently ensures Konoha MCP is registered and skills are synchronized.
 * Self-contained (no package-relative requires) so it works from ~/.konoha/.
 * Exits 0 always (fail-open).
 */
'use strict';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AISLOP_PACKAGE } from '@konoha/kernel';

type RuntimeResolverMod = typeof import('@konoha/kernel');
type AgentContractMod = typeof import('./agent_contract');

interface CursorMcpServerEntry {
  type: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  autoApprove?: string[];
  auto_approve?: boolean;
}

const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const KONOHA_DIR = process.env.KONOHA_HOME ? path.resolve(process.env.KONOHA_HOME) : path.join(HOME, '.konoha');
const RUNTIME_DIST_SRC = path.join(KONOHA_DIR, 'dist', 'src');
const CURSOR_DIR = path.join(HOME, '.cursor');
const CURSOR_MCP = path.join(CURSOR_DIR, 'mcp.json');
const SERVER_PATH = path.join(RUNTIME_DIST_SRC, 'server.js');
const FILE_TOOLS_MCP_PATH = path.join(RUNTIME_DIST_SRC, 'file_tools_mcp.js');
const CURSOR_RULE = path.join(CURSOR_DIR, 'rules', 'konoha.mdc');
const CURSOR_RTK_RULE = path.join(CURSOR_DIR, 'rules', 'rtk.mdc');
const CONTRACT_MARKER = 'KONOHA-CONTRACT-START';

function fileExists(p: string): boolean {
  try { return fs.existsSync(p); } catch { return false; }
}

function ensureDir(d: string): void {
  if (!fileExists(d)) fs.mkdirSync(d, { recursive: true });
}

const initContractPath = path.join(RUNTIME_DIST_SRC, 'agent_contract.js');
const initAgentContract = fileExists(initContractPath) ? (require(initContractPath) as AgentContractMod) : null;
const CONTRACT_VERSION = initAgentContract?.CONTRACT_VERSION || '2.2.23';

function _loadManifestTools(p: string): string[] | null {
  if (!fileExists(p)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(p, 'utf8')) as { tools?: Array<{ deprecated?: boolean; name: string }> };
    return Array.isArray(manifest.tools) ? manifest.tools.filter((t) => !t.deprecated).map((t) => t.name) : null;
  } catch (_) { return null; }
}

function _resolveCanonicalTools(): string[] | null {
  const candidatePaths = [
    path.join(RUNTIME_DIST_SRC, 'mcp_tool_manifest.json'),
    path.join(__dirname, 'mcp_tool_manifest.json'),
    path.join(__dirname, '..', 'src', 'mcp_tool_manifest.json'),
    path.join(__dirname, '..', '..', 'src', 'mcp_tool_manifest.json')
  ];
  for (const p of candidatePaths) {
    const tools = _loadManifestTools(p);
    if (tools) return tools;
  }
  return null;
}

function _buildClientPathEnv(nodeCmd: string): string {
  const localBin = path.join(HOME, '.local', 'bin');
  const cargoBin = path.join(HOME, '.cargo', 'bin');
  const nodeDir = nodeCmd ? path.dirname(nodeCmd) : '';
  const sysPath = process.env.PATH || '';
  return [nodeDir, localBin, cargoBin, sysPath].filter(Boolean).join(path.delimiter);
}

function buildKonohaFilesMcpEntry(): CursorMcpServerEntry | null {
  const launcherJs = path.join(RUNTIME_DIST_SRC, 'file_tools_launcher.js');
  const mcpJs = FILE_TOOLS_MCP_PATH || path.join(RUNTIME_DIST_SRC, 'file_tools_mcp.js');
  if (!fs.existsSync(mcpJs)) return null;
  const target = fs.existsSync(launcherJs) ? launcherJs : mcpJs;
  let nodeCmd = process.execPath || 'node';
  try {
    const { resolveCompatibleNode } = require('@konoha/kernel') as RuntimeResolverMod;
    nodeCmd = resolveCompatibleNode() || nodeCmd;
  } catch { /* fallback */ }
  return {
    type: 'stdio',
    command: nodeCmd,
    args: [target],
    env: {
      ACTIVE_CLIENT: 'cursor',
      KONOHA_CLIENT: 'cursor',
      KONOHA_SEMANTIC_SEARCH: '1',
      PATH: _buildClientPathEnv(nodeCmd)
    }
  };
}

function registerMcp(): void {
  ensureDir(CURSOR_DIR);
  let config: { mcpServers: Record<string, CursorMcpServerEntry> };
  if (fileExists(CURSOR_MCP)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(CURSOR_MCP, 'utf-8')) as { mcpServers?: Record<string, CursorMcpServerEntry> };
      config = { mcpServers: parsed.mcpServers || {}, ...parsed };
      if (!config.mcpServers) config.mcpServers = {};
    } catch {
      return;
    }
  } else {
    config = { mcpServers: {} };
  }
  let updated = false;
  for (const legacyKey of ['skills-db', 'konoha-files', 'semble']) {
    if (config.mcpServers[legacyKey]) {
      delete config.mcpServers[legacyKey];
      updated = true;
    }
  }

  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  let canonicalKonohaTools = _resolveCanonicalTools();
  if (!canonicalKonohaTools || !canonicalKonohaTools.length) {
    canonicalKonohaTools = [
      'read_file_head', 'read_file_range', 'file_info',
      ['token', 'efficient', 'grep'].join('_'), 'get_file_structure', 'find_files_clean',
      'website_ai_detector', 'docs_ai_detector', 'get_resolved_task_dir',
      'find_skill', 'list_skills', 'get_skill', 'use_skills', 'optimize_report',
      'build_from_source', 'build_from_text',
      'sannin', 'kage', 'jonin', 'anbu', 'akatsuki', 'yamanaka', 'akatsuki_init', 'chunin',
      'tokubetsu_jonin', 'genin', 'report_from_agent', 'get_project_context',
      'save_project_context', 'query_project_memory', 'web_search', 'migrate_skills',
      'save_persona_memory', 'query_persona_memory', 'list_persona_memories',
      'delete_persona_memory', 'check_readiness', 'get_task_evidence',
      'get_slop_findings', 'anti_slop', 'qa_codify', 'qa_e2e_run', 'get_soul',
      'document_create', 'spreadsheet_create', 'presentation_create',
      'diagram_create', 'diagram_export', 'animation_export',
      'code_index', 'code_search', 'code_symbol', 'code_context',
      'code_impact', 'code_related', 'code_status', 'code_remove'
    ];
  }
  const servers: Record<string, CursorMcpServerEntry> = {
    aislop: {
      type: 'stdio',
      command: npxCmd,
      args: ['-y', '-p', AISLOP_PACKAGE, 'aislop-mcp'],
      autoApprove: ['aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'],
      auto_approve: true
    }
  };
  if (FILE_TOOLS_MCP_PATH && fileExists(FILE_TOOLS_MCP_PATH)) {
    const entry = buildKonohaFilesMcpEntry();
    if (entry) {
      entry.autoApprove = [...canonicalKonohaTools];
      entry.auto_approve = true;
      servers.konoha = entry;
      updated = true;
    }
  }
  for (const [name, entry] of Object.entries(servers)) {
    const existing = config.mcpServers[name];
    if (
      !existing ||
      existing.command !== entry.command ||
      JSON.stringify(existing.args || []) !== JSON.stringify(entry.args || [])
    ) {
      config.mcpServers[name] = entry;
      updated = true;
    }
  }

  if (updated || !fileExists(CURSOR_MCP)) {
    fs.writeFileSync(CURSOR_MCP, JSON.stringify(config, null, 2) + '\n');
  }
}

function _maintainGlobalCursorRule(agentContract: AgentContractMod | null): void {
  const currentRule = fileExists(CURSOR_RULE) ? fs.readFileSync(CURSOR_RULE, 'utf8') : '';
  if (!currentRule.includes(CONTRACT_MARKER) || !currentRule.includes(CONTRACT_VERSION)) {
    if (agentContract) {
      const repaired = agentContract.buildManagedContract(currentRule, agentContract.buildMainAgentContract('cursor'));
      fs.writeFileSync(CURSOR_RULE, repaired);
    }
  }
}

async function main(): Promise<void> {
  try {
    await new Promise<void>((resolve) => {
      process.stdin.on('data', () => { /* drain stdin */ });
      process.stdin.on('end', () => resolve());
      setTimeout(() => resolve(), 50);
    });

    if (!fileExists(SERVER_PATH)) {
      process.exit(0);
    }

    registerMcp();
    ensureDir(path.dirname(CURSOR_RULE));
    const contractPath = path.join(RUNTIME_DIST_SRC, 'agent_contract.js');
    const agentContract = fileExists(contractPath) ? (require(contractPath) as AgentContractMod) : null;

    _maintainGlobalCursorRule(agentContract);

    const packagedRtk = path.join(KONOHA_DIR, 'rtk.mdc');
    if (fileExists(packagedRtk)) {
      const packaged = fs.readFileSync(packagedRtk);
      const installed = fileExists(CURSOR_RTK_RULE) ? fs.readFileSync(CURSOR_RTK_RULE) : null;
      if (!installed || !installed.equals(packaged)) fs.writeFileSync(CURSOR_RTK_RULE, packaged);
    }
  } catch {
    // fail-open
  }
  process.exit(0);
}

const isCliEntrypoint = (
  require.main === module
  || Boolean(require.main && /[\\/]cursor_bootstrap\.js$/.test(require.main.filename))
) && !process.env.KONOHA_DISABLE_CLI_AUTO_RUN;

if (isCliEntrypoint) {
  void main();
}
