'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

interface ConfigAccessMod {
  loadBinLib: <T>(name: string) => T;
}

interface PlatformUtilsMod {
  fileExists: (target: string) => boolean;
  ensureDir: (dir: string) => void;
  isRtkInstalled: () => boolean;
}

interface PromptMod {
  copyFile: (src: string, dest: string) => void;
}

interface PathsLike {
  SKILLS_DB_DIR?: string;
  DB_PATH?: string;
  SERVER_PATH?: string;
}

type DoctorStatus = 'HEALTHY' | 'REPAIRED' | 'FAILED' | 'WARNING' | 'NOT INSTALLED' | 'ACTIVE' | 'INFO';
type RecordFn = (component: string, status: DoctorStatus, details: string) => void;

interface DoctorResult {
  component: string;
  status: DoctorStatus;
  details: string;
}

const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();
const paths = (require('@konoha/kernel') as ConfigAccessMod).loadBinLib<PathsLike & { DIST_SRC_DIR?: string }>('paths');
const COMPILED_SRC_DIR = paths.DIST_SRC_DIR || __dirname;
const SRC_DIR = fs.existsSync(COMPILED_SRC_DIR) ? COMPILED_SRC_DIR : path.join(path.resolve(__dirname, '..'), 'src');

const SKILLS_DB_DIR = paths.SKILLS_DB_DIR || (process.env.KONOHA_HOME ? path.resolve(process.env.KONOHA_HOME) : path.join(HOME, '.konoha'));
const RUNTIME_DIST_SRC = path.join(SKILLS_DB_DIR, 'dist', 'src');
const DB_PATH = paths.DB_PATH || path.join(SKILLS_DB_DIR, 'konoha.db');
const SERVER_PATH = paths.SERVER_PATH || path.join(RUNTIME_DIST_SRC, 'server.js');
const MIGRATE_PATH = path.join(RUNTIME_DIST_SRC, 'migrate.js');
const FILE_TOOLS_MCP_PATH = path.join(RUNTIME_DIST_SRC, 'file_tools_mcp.js');
const FILE_TOOLS_ROUTER_PATH = path.join(RUNTIME_DIST_SRC, 'file_tools_router.js');
const FILE_TOOLS_LAUNCHER_PATH = path.join(RUNTIME_DIST_SRC, 'file_tools_launcher.js');
const GEMINI_MD_PATH = path.join(HOME, '.gemini', 'GEMINI.md');
const USER_AGENTS_YAML_PATH = path.join(HOME, '.agents', 'agents.yaml');
const MCP_CONFIG_PATH = path.join(HOME, '.gemini', 'config', 'mcp_config.json');

const {
  fileExists,
  ensureDir,
  isRtkInstalled
} = require('@konoha/kernel') as PlatformUtilsMod;
const { copyFile } = (require('@konoha/kernel') as ConfigAccessMod).loadBinLib<PromptMod>('prompt');

function checkSingleFile(srcRel: string, destPath: string, label: string, record: RecordFn, autoRepair: boolean): void {
  const srcPath = path.join(SRC_DIR, srcRel);
  if (fileExists(destPath)) {
    record(label, 'HEALTHY', 'File is present and healthy');
    return;
  }
  if (autoRepair && fileExists(srcPath)) {
    ensureDir(path.dirname(destPath));
    try {
      copyFile(srcPath, destPath);
      record(label, 'REPAIRED', 'Restored missing file from package templates');
      return;
    } catch (e) {
      process.stderr.write(`[doctor] Repair failed for ${label}: ${(e as Error).message}\n`);
      record(label, 'FAILED', `Repair failed: ${(e as Error).message}`);
      return;
    }
  }
  record(label, 'FAILED', 'File missing');
}

function checkCoreFiles(record: RecordFn, autoRepair: boolean): void {
  const files: Array<[string, string, string]> = [
    ['db.js', path.join(RUNTIME_DIST_SRC, 'db.js'), 'DB Module (db.js)'],
    ['server.js', SERVER_PATH, 'Server File (server.js)'],
    ['migrate.js', MIGRATE_PATH, 'Migration Script (migrate.js)'],
    ['prompt_hook.js', path.join(RUNTIME_DIST_SRC, 'prompt_hook.js'), 'Prompt Hook Script (prompt_hook.js)'],
    ['antigravity_subagent_hook.js', path.join(RUNTIME_DIST_SRC, 'antigravity_subagent_hook.js'), 'Subagent Hook Script (antigravity_subagent_hook.js)'],
    ['file_tools_mcp.js', FILE_TOOLS_MCP_PATH, 'File Tools MCP (file_tools_mcp.js)'],
    ['file_tools_router.js', FILE_TOOLS_ROUTER_PATH, 'File Tools Router (file_tools_router.js)'],
    ['file_tools_launcher.js', FILE_TOOLS_LAUNCHER_PATH, 'File Tools Launcher (file_tools_launcher.js)']
  ];
  for (const [src, dest, label] of files) {
    checkSingleFile(src, dest, label, record, autoRepair);
  }
  for (const [pkgLabel, pkgRel] of [
    ['Kernel Package (@konoha/kernel)', path.join('packages', 'kernel', 'dist', 'index.js')],
    ['Domain Package (@konoha/domain)', path.join('packages', 'domain', 'dist', 'index.js')]
  ]) {
    const dest = path.join(SKILLS_DB_DIR, pkgRel);
    const repoFallback = path.join(path.resolve(SRC_DIR, '..'), pkgRel);
    const present = fileExists(dest) || fileExists(repoFallback);
    record(pkgLabel, present ? 'HEALTHY' : 'FAILED', present ? 'Package entrypoint is present and healthy' : 'Package entrypoint missing');
  }
  record('Database File (konoha.db)', fileExists(DB_PATH) ? 'HEALTHY' : 'FAILED', fileExists(DB_PATH) ? 'Database file is present' : 'Database file missing');
}

function checkMcpConfigJson(record: RecordFn, autoRepair: boolean): void {
  if (fileExists(MCP_CONFIG_PATH)) {
    let cfg: { mcpServers?: Record<string, unknown> };
    try {
      cfg = JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, 'utf-8')) as { mcpServers?: Record<string, unknown> };
    } catch {
      record('MCP Config (mcp_config.json)', 'FAILED', 'Invalid JSON config');
      return;
    }
    const servers = cfg.mcpServers || {};
    if (servers.konoha && servers.aislop) {
      record('MCP Config (mcp_config.json)', 'HEALTHY', 'konoha and aislop are active');
    } else if (autoRepair) {
      try {
        (require('./antigravity_manager') as { ensureAntigravitySetup: (opts: { silent: boolean }) => void }).ensureAntigravitySetup({ silent: true });
        record('MCP Config (mcp_config.json)', 'REPAIRED', 'Registered konoha and aislop in config');
      } catch (repairErr) {
        const msg = repairErr instanceof Error ? repairErr.message : String(repairErr);
        record('MCP Config (mcp_config.json)', 'FAILED', `Repair failed for mcp_config.json: ${msg}`);
      }
    } else {
      record('MCP Config (mcp_config.json)', 'WARNING', 'Some MCP servers not registered');
    }
  } else if (autoRepair) {
    try {
      (require('./antigravity_manager') as { ensureAntigravitySetup: (opts: { silent: boolean }) => void }).ensureAntigravitySetup({ silent: true });
      record('MCP Config (mcp_config.json)', 'REPAIRED', 'Registered konoha and aislop in config');
    } catch {
      record('MCP Config (mcp_config.json)', 'FAILED', 'Missing mcp_config.json');
    }
  } else {
    record('MCP Config (mcp_config.json)', 'FAILED', 'Missing mcp_config.json');
  }
}

function checkClientsIntegration(record: RecordFn, autoRepair = false): void {
  record('GEMINI Instructions (GEMINI.md)', fileExists(GEMINI_MD_PATH) ? 'HEALTHY' : 'WARNING', fileExists(GEMINI_MD_PATH) ? 'Instructions are active' : 'Missing ~/.gemini/GEMINI.md');
  record('AGENTS Definition (agents.yaml)', fileExists(USER_AGENTS_YAML_PATH) ? 'HEALTHY' : 'WARNING', fileExists(USER_AGENTS_YAML_PATH) ? 'Ninja ranks are active' : 'Missing ~/.agents/agents.yaml');

  try {
    const cursorMgr = require('./cursor_manager') as { isCursorInstalled: () => boolean };
    record('Cursor IDE/CLI (~/.cursor/)', cursorMgr.isCursorInstalled() ? 'HEALTHY' : 'NOT INSTALLED', 'Cursor configuration status');
  } catch { /* best-effort */ }

  try {
    const mcpClients = require('./mcp_clients_manager') as {
      isClaudeCodeInstalled: () => boolean;
      isCommandCodeInstalled: () => boolean;
    };
    record('Claude Code (~/.claude.json)', mcpClients.isClaudeCodeInstalled() ? 'HEALTHY' : 'NOT INSTALLED', 'Claude Code status');
    record('Command Code (~/.commandcode/mcp.json)', mcpClients.isCommandCodeInstalled() ? 'HEALTHY' : 'NOT INSTALLED', 'Command Code status');
  } catch { /* best-effort */ }

  try {
    const opencodeMgr = require('./opencode_manager') as { isOpenCodeInstalled: () => boolean };
    record('OpenCode (~/.config/opencode/opencode.json)', opencodeMgr.isOpenCodeInstalled() ? 'HEALTHY' : 'NOT INSTALLED', 'OpenCode status');
  } catch { /* best-effort */ }

  try {
    const codexMgr = require('./codex_manager') as { isCodexInstalled: () => boolean };
    record('Codex (~/.codex/config.toml)', codexMgr.isCodexInstalled() ? 'HEALTHY' : 'NOT INSTALLED', 'Codex status');
  } catch { /* best-effort */ }

  try {
    const ompMgr = require('./omp_manager') as {
      getOmpStatus?: () => { installed?: boolean; configured?: boolean } | null;
      isOmpInstalled: () => boolean;
    };
    const omp = ompMgr.getOmpStatus ? ompMgr.getOmpStatus() : null;
    const ompInstalled = omp ? omp.installed : ompMgr.isOmpInstalled();
    record('OMP (~/.omp/agent/mcp.json)', ompInstalled ? 'HEALTHY' : 'NOT INSTALLED', ompInstalled ? (omp && omp.configured ? 'OMP MCP configured' : 'OMP installed') : 'OMP agent not installed');
  } catch { /* best-effort */ }

  try {
    const agMgr = require('./antigravity_manager') as {
      getAntigravityStatus?: () => { mcpConfigExists?: boolean; schemasCount?: number } | null;
    };
    const ag = agMgr.getAntigravityStatus ? agMgr.getAntigravityStatus() : null;
    const agInstalled = fileExists(path.join(HOME, '.gemini', 'config', 'mcp_config.json')) ||
      fileExists(path.join(HOME, '.gemini', 'antigravity-cli')) ||
      Boolean(ag && ag.mcpConfigExists);
    record(
      'Antigravity (~/.gemini/antigravity/)',
      agInstalled ? 'HEALTHY' : 'NOT INSTALLED',
      agInstalled ? `Antigravity MCP configured (${ag ? ag.schemasCount : 0} tool schemas)` : 'Antigravity MCP config not found'
    );
  } catch { /* best-effort */ }

  try {
    const piMgr = require('./pi_manager') as { isPiInstalled: () => boolean };
    record('Pi (~/.pi/agent/mcp.json)', piMgr.isPiInstalled() ? 'HEALTHY' : 'NOT INSTALLED', 'Pi status');
  } catch { /* best-effort */ }

  (require('./doctor_3d') as { check3DToolchain: (record: RecordFn, autoRepair: boolean) => void }).check3DToolchain(record, autoRepair);

  record('RTK (Token Killer)', isRtkInstalled() ? 'ACTIVE' : 'WARNING', isRtkInstalled() ? 'rtk binary available' : 'rtk not detected in PATH');
}

interface AgentLike {
  name: string;
  skills?: string[];
  [key: string]: unknown;
}

function repairKageAntislopSkill(record: RecordFn): boolean {
  try {
    const agentMgr = require('./agent_manager') as {
      loadAgents: (a: boolean, b: boolean) => AgentLike[];
      saveAgents: (agents: AgentLike[]) => void;
    };
    const agents = agentMgr.loadAgents(true, true);
    const kage = agents.find((a) => a.name === 'kage');
    if (kage) {
      if (!Array.isArray(kage.skills)) kage.skills = [];
      if (!kage.skills.includes('antislop')) kage.skills.push('antislop');
      agentMgr.saveAgents(agents);
      const dbAgents = require('@konoha/kernel') as { bulkImportAgents: (agents: AgentLike[], dbPath: string) => void };
      dbAgents.bulkImportAgents(agents, DB_PATH);
      record('Anti-Slop Gate (Kage)', 'REPAIRED', 'Restored and registered anti-slop skill for Kage reviewer');
      return true;
    }
  } catch { /* best-effort */ }
  return false;
}

function _readDoctorQueryFlag(
  conn: { prepare: (sql: string) => { get: () => Record<string, unknown> | undefined } },
  sql: string,
  site: string
): Record<string, unknown> | undefined {
  try {
    return conn.prepare(sql).get();
  } catch (err) {
    if (!/no such table/i.test(err instanceof Error ? err.message : String(err))) {
      require('@konoha/kernel').swallow(err, site);
    }
    return undefined;
  }
}

function checkSdlcGovernance(record: RecordFn, autoRepair: boolean): void {
  if (!autoRepair && !fileExists(DB_PATH)) {
    record('SDLC Governance', 'WARNING', 'Database file missing; skipped SDLC inspection (run konoha doctor --fix to initialize)');
    return;
  }
  try {
    const dbModule = require('./db') as {
      getConnection: (dbPath: string) => {
        prepare: (sql: string) => { get: () => Record<string, unknown> | undefined; run?: () => void };
        close: () => void;
      };
      setupSchema: (conn: unknown) => void;
    };
    const SqliteDriver = (require('@konoha/kernel') as { SqliteDatabase: new (p: string, o?: { readonly?: boolean; fileMustExist?: boolean }) => {
      prepare: (sql: string) => { get: () => Record<string, unknown> | undefined };
      close: () => void;
    } }).SqliteDatabase;
    const conn = autoRepair
      ? dbModule.getConnection(DB_PATH)
      : new SqliteDriver(DB_PATH, { readonly: true, fileMustExist: true });
    try {
      if (autoRepair) dbModule.setupSchema(conn);
      const enabledBridges = _readDoctorQueryFlag(conn, 'SELECT count(*) as count FROM bridges WHERE enabled = 1', 'doctor:bridges_query');
      const bridgeCount = enabledBridges ? Number(enabledBridges.count || 0) : 0;
      if (bridgeCount < 2) {
        record('Cross-Provider Review Setup', 'INFO', `${bridgeCount} bridge(s) enabled. Cross-provider review falls back to same-provider if configured.`);
      } else {
        record('Cross-Provider Review Setup', 'HEALTHY', `${bridgeCount} bridges enabled for independent second-opinion reviews`);
      }

      const antislopRow = _readDoctorQueryFlag(
        conn,
        "SELECT 1 FROM skills WHERE name = 'antislop' OR name = 'kage-skill/antislop' OR name LIKE '%antislop%' LIMIT 1",
        'doctor:antislop_skill_query'
      );
      const kageRow = _readDoctorQueryFlag(conn, "SELECT skills FROM agents WHERE name = 'kage'", 'doctor:kage_skills_query');
      const kageSkills = (kageRow && typeof kageRow.skills === 'string') ? kageRow.skills.toLowerCase() : '';
      let hasAntislopSkill = kageSkills.includes('antislop') || kageSkills.includes('anti-slop') || kageSkills.includes('aislop') || (kageSkills.includes('kage-skill') && Boolean(antislopRow));
      if (!hasAntislopSkill && autoRepair) {
        hasAntislopSkill = repairKageAntislopSkill(record);
      }

      if (hasAntislopSkill) {
        record('Anti-Slop Gate (Kage)', 'HEALTHY', 'Anti-slop skill loaded for Kage reviewer');
      } else if (!autoRepair) {
        record('Anti-Slop Gate (Kage)', 'WARNING', 'anti-slop skill not installed for kage (falls back to core zero-slop checks)');
      }
    } finally {
      try { conn.close(); } catch (_) { /* best-effort */ }
    }
  } catch (err) {
    record('SDLC Governance', 'WARNING', `Unable to inspect SDLC governance database: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function getDiagnostics(autoRepair = false): { results: DoctorResult[]; repairsDone: number; hasErrors: boolean; healthy: boolean } {
  const results: DoctorResult[] = [];
  let repairsDone = 0;
  let hasErrors = false;

  const record: RecordFn = (component, status, details) => {
    results.push({ component, status, details });
    if (status === 'FAILED') hasErrors = true;
    if (status === 'REPAIRED') repairsDone++;
  };

  const nodeVersion = process.version;
  const majorVersion = parseInt(nodeVersion.slice(1).split('.')[0], 10);
  if (majorVersion < 24) {
    record('Node.js Environment', 'FAILED', `Node.js >= 24 is required, found ${nodeVersion}`);
  } else {
    record('Node.js Environment', 'ACTIVE', `${nodeVersion} (${process.execPath})`);
  }

  checkCoreFiles(record, autoRepair);
  checkMcpConfigJson(record, autoRepair);
  checkClientsIntegration(record, autoRepair);
  checkSdlcGovernance(record, autoRepair);

  return { results, repairsDone, hasErrors, healthy: !hasErrors };
}

function runRepairs(_ = 'all'): ReturnType<typeof getDiagnostics> {
  return getDiagnostics(true);
}

export {
  getDiagnostics,
  runRepairs
};