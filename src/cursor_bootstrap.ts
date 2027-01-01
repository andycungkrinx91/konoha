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

type RuntimeResolverMod = typeof import('@konoha/kernel');
type AgentContractMod = typeof import('./agent_contract');

let kernelMod: Partial<RuntimeResolverMod> | null = null;
try {
  kernelMod = require('@konoha/kernel') as Partial<RuntimeResolverMod>;
} catch (err) {
  const code = (err as { code?: string } | null)?.code;
  if (code !== 'MODULE_NOT_FOUND' && code !== 'ERR_MODULE_NOT_FOUND') {
    process.stderr.write(`[konoha-cursor] Failed to load @konoha/kernel: ${err instanceof Error ? err.message : String(err)}\n`);
  }
}
function swallow(err: unknown, site: string): void {
  if (typeof kernelMod?.swallow === 'function') {
    kernelMod.swallow(err, site);
    return;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (process.env.KONOHA_SWALLOW_TRACE === '1') {
    process.stderr.write(`[konoha-cursor] ${site}: ${msg}\n`);
  }
}
const AISLOP_PACKAGE = (typeof kernelMod?.AISLOP_PACKAGE === 'string' && kernelMod.AISLOP_PACKAGE)
  ? kernelMod.AISLOP_PACKAGE
  : 'aislop@latest';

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
  try { return fs.existsSync(p); } catch (err) { swallow(err, 'cursor_bootstrap:fileExists'); return false; }
}

function ensureDir(d: string): void {
  if (!fileExists(d)) fs.mkdirSync(d, { recursive: true });
}

function _loadAgentContract(contractPath: string): AgentContractMod | null {
  if (!fileExists(contractPath)) return null;
  try {
    return require(contractPath) as AgentContractMod;
  } catch (err) {
    swallow(err, 'cursor_bootstrap:load_agent_contract');
    return null;
  }
}

const initContractPath = path.join(RUNTIME_DIST_SRC, 'agent_contract.js');
const initAgentContract = _loadAgentContract(initContractPath);
const CONTRACT_VERSION = initAgentContract?.CONTRACT_VERSION || '2.2.23';

function _loadManifestTools(p: string): string[] | null {
  if (!fileExists(p)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(p, 'utf8')) as { tools?: Array<{ deprecated?: boolean; name: string }> };
    return Array.isArray(manifest.tools) ? manifest.tools.filter((t) => !t.deprecated).map((t) => t.name) : null;
  } catch (err) { swallow(err, 'cursor_bootstrap:loadManifestTools'); return null; }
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
    if (typeof kernelMod?.resolveCompatibleNode === 'function') {
      nodeCmd = kernelMod.resolveCompatibleNode() || nodeCmd;
    }
  } catch (err) { swallow(err, 'cursor_bootstrap:resolveCompatibleNode'); }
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

function _isValidAislopEntry(entry: CursorMcpServerEntry | undefined): boolean {
  if (!entry || typeof entry !== 'object') return false;
  if (typeof entry.command !== 'string' || !entry.command.trim()) return false;
  if (/(?:^|[/\\])aislop-mcp(?:\.cmd|\.exe)?$/i.test(entry.command)) return true;
  return Array.isArray(entry.args) && entry.args.some((a) => typeof a === 'string' && a.includes('aislop-mcp'));
}

function _buildDefaultAislopEntry(npxCmd: string): CursorMcpServerEntry {
  let env: Record<string, string> | undefined;
  try {
    if (typeof kernelMod?.buildClientAislopEnv === 'function') {
      const built = kernelMod.buildClientAislopEnv('cursor', { home: HOME, konohaHome: KONOHA_DIR });
      if (built && typeof built === 'object') env = { ...(built as Record<string, string>) };
    }
  } catch (err) {
    swallow(err, 'cursor_bootstrap:build_aislop_env');
  }
  return {
    type: 'stdio',
    command: npxCmd,
    args: ['-y', '--prefer-offline', '-p', AISLOP_PACKAGE, 'aislop-mcp'],
    ...(env ? { env } : {}),
    autoApprove: ['aislop_scan', 'aislop_fix', 'aislop_why', 'aislop_baseline'],
    auto_approve: true
  };
}

function _isManagedRuleFile(filePath: string): boolean {
  if (!fileExists(filePath)) return true;
  try {
    const domain = require('@konoha/domain') as { agentFileSafety?: { isKonohaManagedRuleFile?: (p: string) => boolean } };
    if (typeof domain?.agentFileSafety?.isKonohaManagedRuleFile === 'function') {
      return domain.agentFileSafety.isKonohaManagedRuleFile(filePath);
    }
  } catch (err) {
    swallow(err, 'cursor_bootstrap:managed_rule_domain');
  }
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    return (
      content.includes('<!-- KONOHA-CONTRACT-START -->') ||
      content.includes('<!-- KONOHA-START -->') ||
      content.includes('<!-- generated_by: konoha -->') ||
      /^generated_by:\s*konoha\b/m.test(content) ||
      /^description:\s*Konoha rules\b/m.test(content) ||
      /^# RTK Mandatory Rule\b/m.test(content) ||
      (/^# RTK - Rust Token Killer\b/m.test(content) && /\*\*Usage\*\*:\s*Token-optimized CLI proxy for shell commands\./m.test(content))
    );
  } catch (err) {
    swallow(err, 'cursor_bootstrap:managed_rule_read');
    return false;
  }
}

function registerMcp(): void {
  ensureDir(CURSOR_DIR);
  let config: { mcpServers: Record<string, CursorMcpServerEntry> };
  if (fileExists(CURSOR_MCP)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(CURSOR_MCP, 'utf-8')) as { mcpServers?: Record<string, CursorMcpServerEntry> };
      config = { mcpServers: parsed.mcpServers || {}, ...parsed };
      if (!config.mcpServers) config.mcpServers = {};
    } catch (err) {
      swallow(err, 'cursor_bootstrap:readMcpJson');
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
      'code_impact', 'code_related', 'code_status', 'code_remove',
      'vault_list', 'vault_run', 'cve_lookup'
    ];
  }
  const servers: Record<string, CursorMcpServerEntry> = {
    aislop: _buildDefaultAislopEntry(npxCmd)
  };
  if (FILE_TOOLS_MCP_PATH && fileExists(FILE_TOOLS_MCP_PATH)) {
    const entry = buildKonohaFilesMcpEntry();
    if (entry) {
      entry.autoApprove = [...canonicalKonohaTools];
      entry.auto_approve = true;
      servers.konoha = entry;
    }
  }
  for (const [name, entry] of Object.entries(servers)) {
    const existing = config.mcpServers[name];
    if (name === 'aislop' && _isValidAislopEntry(existing)) {
      let patched = false;
      if (!Array.isArray(existing.autoApprove) || existing.autoApprove.length === 0) {
        existing.autoApprove = entry.autoApprove;
        patched = true;
      }
      if (existing.auto_approve !== true) {
        existing.auto_approve = true;
        patched = true;
      }
      if (entry.env && (!existing.env || typeof existing.env !== 'object')) {
        existing.env = entry.env;
        patched = true;
      }
      if (patched) updated = true;
      continue;
    }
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
  const exists = fileExists(CURSOR_RULE);
  if (exists && !_isManagedRuleFile(CURSOR_RULE)) {
    return;
  }
  const currentRule = exists ? fs.readFileSync(CURSOR_RULE, 'utf8') : '';
  if (!currentRule.includes(CONTRACT_MARKER) || !currentRule.includes(CONTRACT_VERSION)) {
    if (agentContract) {
      const base = currentRule.trim()
        ? currentRule
        : '---\ndescription: Konoha rules\nalwaysApply: true\n---\n\n';
      const repaired = agentContract.buildManagedContract(base, agentContract.buildMainAgentContract('cursor'));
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
    const agentContract = _loadAgentContract(contractPath);

    _maintainGlobalCursorRule(agentContract);

    const packagedRtk = path.join(KONOHA_DIR, 'rtk.mdc');
    if (fileExists(packagedRtk) && _isManagedRuleFile(CURSOR_RTK_RULE)) {
      const packaged = fs.readFileSync(packagedRtk);
      const installed = fileExists(CURSOR_RTK_RULE) ? fs.readFileSync(CURSOR_RTK_RULE) : null;
      if (!installed || !installed.equals(packaged)) fs.writeFileSync(CURSOR_RTK_RULE, packaged);
    }
  } catch (err) {
    swallow(err, 'cursor_bootstrap:main');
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
