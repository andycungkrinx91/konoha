/**
 * bin/lib/paths.js — Centralized Konoha path definitions.
 *
 * Previously every module (agent_manager.js, cli.js, cursor_manager.js,
 * deploy_utils.js, mcp_clients_manager.js, antigravity_manager.js,
 * cursor_bootstrap.js, skill_manager.js, antigravity_subagent_hook.js,
 * file_tools_mcp.js, file_tools_router.js) defined its own HOME, SKILLS_DB_DIR,
 * SERVER_PATH, etc. This created massive duplication and inconsistency.
 *
 * This module is the single source of truth for all Konoha-managed paths.
 *
 * IMPORTANT: Do NOT rename or reorder any exported constant. Every consumer
 * imports by name. If a path changes, update it here only.
 *
 * DESIGN NOTES:
 * - All user-homedir paths are built at require-time so they reflect the
 *   actual home even if HOME env var differs between processes.
 * - __dirname-relative paths (SRC_DIR, TOOLS_DIR, etc.) are fixed at
 *   build/install time and are process-independent.
 * - Antigravity paths (ANTIGRAVITY_*) mirror .gemini/antigravity-* conventions.
 * - IDE paths (CURSOR_, CLAUDE_) mirror each editor's config locations.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { getConfigValue } = require('./config_defaults');
const { FIXED_MIGRATE_TIMEOUT_MS, FIXED_INSTALLER_TIMEOUT_MS } = require('@konoha/primitives');


/** Home directory (~) */
const HOME = process.env.HOME || process.env.USERPROFILE || os.homedir();

/** Physical directory of this module: `bin/lib` or `dist/bin/lib` when compiled. */
const _physicalDir = __dirname;

/**
 * True when running from the compiled tree. Roots are mapped back to the repo
 * so every path below still names the real `src/`, `docs/` and `package.json`;
 * a `dist`-rooted SRC_DIR would make the installer copy compiled shims instead
 * of the sources it deploys.
 */
const _compiledLayout = path.basename(path.resolve(_physicalDir, '..', '..')) === 'dist';

/** Project `bin/` directory, in either layout. */
const BIN_DIR = _compiledLayout
  ? path.resolve(_physicalDir, '..', '..', '..', 'bin')
  : path.resolve(_physicalDir, '..');

/** Parent dir relative to bin/ (project root) */
const PROJECT_ROOT = path.resolve(BIN_DIR, '..');

/** Project `bin/lib` directory, in either layout (never `dist/`). */
const LIB_DIR = path.join(BIN_DIR, 'lib');


const KONOHA = path.join(HOME, '.konoha');
const SKILLS_DB_DIR = KONOHA;

/** Compiled runtime source directory under ~/.konoha/dist/src */
const KONOHA_RUNTIME_SRC_DIR = path.join(KONOHA, 'dist', 'src');

/** Main server entry point */
const SERVER_PATH = path.join(KONOHA_RUNTIME_SRC_DIR, 'server.js');

/** Migration entry point */
const MIGRATE_PATH = path.join(KONOHA_RUNTIME_SRC_DIR, 'migrate.js');

/**
 * Migration timeout: 1800s (1,800,000 ms) default for FTS5 + neural vector
 * embedding generation, decoupled from the 3600s installer ceiling.
 */
const _rawMigrateBudgetSec = Number(getConfigValue('migrate_time_budget_seconds'));
const MIGRATION_TIMEOUT_MS = Number.isFinite(_rawMigrateBudgetSec) && _rawMigrateBudgetSec > 0
  ? Math.round(_rawMigrateBudgetSec * 1000)
  : FIXED_MIGRATE_TIMEOUT_MS;

/**
 * Canonical budget (3600s / 3,600,000 ms) for install / upgrade / build
 * package-manager and toolchain subprocesses on slow networks.
 */
const _rawInstallBuildMigrateMs = Number(getConfigValue('install_build_migrate_timeout_ms'));
const INSTALL_BUILD_MIGRATE_TIMEOUT_MS = Number.isFinite(_rawInstallBuildMigrateMs) && _rawInstallBuildMigrateMs > 0
  ? _rawInstallBuildMigrateMs
  : FIXED_INSTALLER_TIMEOUT_MS;

const _rawInstallTimeoutMs = Number(getConfigValue('install_timeout_ms'));
const INSTALLER_TIMEOUT_MS = Number.isFinite(_rawInstallTimeoutMs) && _rawInstallTimeoutMs > 0
  ? _rawInstallTimeoutMs
  : INSTALL_BUILD_MIGRATE_TIMEOUT_MS;

/**
 * Service ports. Overridable from ~/.konoha/config.json so a port collision is a
 * config change, not a source edit.
 */
const UI_PORT = Number(getConfigValue('ui_port'));
const GATEWAY_PORT = Number(getConfigValue('gateway_port'));
const BRIDGE_PORT = Number(getConfigValue('bridge_port'));
const NINE_ROUTER_PORT = Number(getConfigValue('nine_router_port'));

/** SQLite database */
const DB_PATH = process.env.KONOHA_DB_PATH
  ? path.normalize(process.env.KONOHA_DB_PATH)
  : path.join(KONOHA, 'konoha.db');

/** Deploy fingerprint */
const FINGERPRINT_PATH = path.join(KONOHA, '.deploy-fingerprint');

/** Bridges configuration */
const BRIDGES_JSON_PATH = path.join(KONOHA, 'bridges.json');

/** File-tools subdirectory */
const FILE_TOOLS_DIR = path.join(KONOHA_RUNTIME_SRC_DIR, 'file_tools');

/** file_tools_mcp.js in ~/.konoha/dist/src */
const FILE_TOOLS_MCP_PATH = path.join(KONOHA_RUNTIME_SRC_DIR, 'file_tools_mcp.js');

/** file_tools_launcher.sh in ~/.konoha/dist/src */
const FILE_TOOLS_LAUNCHER_PATH = path.join(KONOHA_RUNTIME_SRC_DIR, 'file_tools_launcher.sh');

/** file_tools_launcher.js in ~/.konoha/dist/src */
const FILE_TOOLS_LAUNCHER_JS = path.join(KONOHA_RUNTIME_SRC_DIR, 'file_tools_launcher.js');

/** Python executable cache file */
const FILE_TOOLS_PYTHON_CMD_FILE = path.join(KONOHA, '.python_cmd');

/** Node.js executable cache file */
const FILE_TOOLS_NODE_PATH_FILE = path.join(KONOHA, '.node_exec_path');

/** Konoha temp/scratch base */
const TMP_DIR = path.join(KONOHA, 'tmp');

/** file_tools_router.js in ~/.konoha/dist/src */
const FILE_TOOLS_ROUTER_PATH = path.join(KONOHA_RUNTIME_SRC_DIR, 'file_tools_router.js');

/** file_tools dir in ~/.konoha (alias for FILE_TOOLS_DIR) */
const FILE_TOOLS_PY_DIR = FILE_TOOLS_DIR;

/** file_tools/ dir next to router.js (src/file_tools/) — different from ~/.konoha/file_tools */
const TOOL_WORKERS_DIR = path.join(PROJECT_ROOT, 'src', 'file_tools');


const AGENTS = path.join(HOME, '.agents');
const AGENTS_SKILLS = path.join(AGENTS, 'skills');

/** User agent definitions YAML */
const USER_AGENTS_YAML_PATH = path.join(AGENTS, 'agents.yaml');

/** Global agent docs */
const AGENTS_MD_PATH = path.join(AGENTS, 'AGENTS.md');


/** Source directory (src/) — always the real sources, never `dist/`. */
const SRC_DIR = path.join(PROJECT_ROOT, 'src');

/** Compiled source runtime directory (dist/src/). */
const DIST_SRC_DIR = path.join(PROJECT_ROOT, 'dist', 'src');

/** Compiled CLI runtime directory (dist/bin/). */
const DIST_BIN_DIR = path.join(PROJECT_ROOT, 'dist', 'bin');

/** Compiled templates runtime directory under ~/.konoha/dist/templates */
const DIST_TEMPLATES_DIR = path.join(SKILLS_DB_DIR, 'dist', 'templates');

function _candidateTemplateDirs(): string[] {
  const candidates: string[] = [
    path.join(PROJECT_ROOT, 'src', 'templates'),
    path.join(PROJECT_ROOT, 'dist', 'templates'),
    DIST_TEMPLATES_DIR
  ];
  const envRoot = process.env.KONOHA_UPGRADE_SOURCE_ROOT || process.env.KONOHA_PACK_BRIDGE_SOURCE_ROOT || '';
  if (envRoot) {
    candidates.push(path.join(envRoot, 'src', 'templates'), path.join(envRoot, 'dist', 'templates'));
  }
  const markerPath = path.join(SKILLS_DB_DIR, '.package_root');
  if (fs.existsSync(markerPath)) {
    try {
      const recorded = fs.readFileSync(markerPath, 'utf8').trim();
      if (recorded) {
        candidates.push(path.join(recorded, 'src', 'templates'), path.join(recorded, 'dist', 'templates'));
      }
    } catch (err) {
      if (process.env.KONOHA_DEBUG_ERRORS) process.stderr.write(`[paths:candidateTemplateDirs] ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  const nodeModBases = [
    path.resolve(process.execPath, '..', '..', 'lib', 'node_modules'),
    path.resolve(process.execPath, '..', 'node_modules'),
    process.env.NPM_CONFIG_PREFIX ? path.join(process.env.NPM_CONFIG_PREFIX, 'lib', 'node_modules') : '',
    process.env.NPM_CONFIG_PREFIX ? path.join(process.env.NPM_CONFIG_PREFIX, 'node_modules') : '',
    path.join(HOME, '.npm-global', 'lib', 'node_modules'),
    path.join(HOME, '.local', 'share', 'pnpm', 'global', '5', 'node_modules')
  ].filter(Boolean);
  for (const base of nodeModBases) {
    for (const pkg of ['konoha-mcp', 'konoha']) {
      candidates.push(path.join(base, pkg, 'src', 'templates'));
    }
  }
  return Array.from(new Set(candidates));
}

function resolveTemplatesDir(): string {
  const candidates = _candidateTemplateDirs();
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'skills', 'genin-skill', 'SKILL.md'))) return dir;
  }
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  return path.join(SRC_DIR, 'templates');
}

function resolvePackagedSkillsDir(): string {
  const candidates = _candidateTemplateDirs();
  for (const dir of candidates) {
    const skillsDir = path.join(dir, 'skills');
    if (fs.existsSync(path.join(skillsDir, 'genin-skill', 'SKILL.md'))) return skillsDir;
  }
  return path.join(resolveTemplatesDir(), 'skills');
}

/** Template directory (src/templates/ or synced dist/templates/) */
const TEMPLATES_DIR = resolveTemplatesDir();

const DEFAULT_AGENTS_YAML_PATH = path.join(TEMPLATES_DIR, 'agents.yaml');
const GEMINI_TEMPLATE_PATH = path.join(TEMPLATES_DIR, 'GEMINI.md');
const AGENTS_TEMPLATE_PATH = path.join(TEMPLATES_DIR, 'AGENTS.md');

/** Docs directory (docs/) */
const DOCS_DIR = path.join(PROJECT_ROOT, 'docs');

/** Docs templates directory (docs/templates/) */
const DOCS_TEMPLATES_DIR = path.join(DOCS_DIR, 'templates');


const GEMINI = path.join(HOME, '.gemini');
const GEMINI_MD_PATH = path.join(GEMINI, 'GEMINI.md');

const ANTIGRAVITY_CLI = path.join(GEMINI, 'antigravity-cli');
const ANTIGRAVITY_IDE = path.join(GEMINI, 'antigravity-ide');

/** Default skills search dirs (in order of precedence) */
const DEFAULT_SKILLS_DIRS = [
  AGENTS_SKILLS, // ~/.agents/skills
  path.join(ANTIGRAVITY_CLI, 'skills'), // ~/.gemini/antigravity-cli/skills
  path.join(HOME, '.cursor', 'skills'),
  path.join(HOME, '.commandcode', 'skills'),
  path.join(HOME, '.claude', 'skills'),
  path.join(HOME, '.gemini', 'skills'),
  path.join(HOME, '.config', 'opencode', 'skills'),
  path.join(HOME, '.opencode', 'skills'),
  path.join(HOME, '.codex', 'skills'),
  path.join(HOME, '.omp', 'agent', 'skills'),
  // Written by getGlobalHarnessSkillTargets, so `konoha status` must count it or
  // a fresh install reports one root fewer than `konoha init` just mirrored.
  path.join(HOME, '.pi', 'agent', 'skills'),
];

/** Antigravity agent deployment targets */
const ANTIGRAVITY_AGENTS_GLOBAL = path.join(GEMINI, 'config', 'agents');
const ANTIGRAVITY_CLI_GLOBAL = path.join(ANTIGRAVITY_CLI, 'agents');
const ANTIGRAVITY_IDE_GLOBAL = path.join(ANTIGRAVITY_IDE, 'agents');

/** CLI settings */
const SETTINGS_PATH = path.join(ANTIGRAVITY_CLI, 'settings.json');

/** MCP schema directory for antigravity-cli */
const SCHEMA_DIR = path.join(ANTIGRAVITY_CLI, 'mcp', 'konoha');

/** CLI brain conversation dir template */
function getAntigravityCliBrainDir(convId: string): string {
  return path.join(ANTIGRAVITY_CLI, 'brain', convId);
}

/** IDE brain conversation dir template */
function getAntigravityIdeBrainDir(convId: string): string {
  return path.join(ANTIGRAVITY_IDE, 'brain', convId);
}

/** CLI global brain dir */
const ANTIGRAVITY_CLI_BRAIN = path.join(ANTIGRAVITY_CLI, 'brain');

/** IDE global brain dir */
const ANTIGRAVITY_IDE_BRAIN = path.join(ANTIGRAVITY_IDE, 'brain');

/** CLI/MCP config directory */
const GEMINI_CONFIG = path.join(GEMINI, 'config');
const MCP_CONFIG_PATH = path.join(GEMINI_CONFIG, 'mcp_config.json');
const HOOKS_PATH = path.join(GEMINI_CONFIG, 'hooks.json');

/** Legacy alias for antigravity_subagent_hook.js */
const GLOBAL_CLI_AGENTS_DIR = path.join(ANTIGRAVITY_CLI, 'agents');

/** Legacy alias for antigravity_subagent_hook.js */
const GLOBAL_IDE_AGENTS_DIR = path.join(ANTIGRAVITY_IDE, 'agents');

/** Legacy alias for antigravity_subagent_hook.js */
const GLOBAL_CONFIG_AGENTS_DIR = path.join(GEMINI_CONFIG, 'agents');


const CURSOR_DIR = path.join(HOME, '.cursor');
const CURSOR_MCP = path.join(CURSOR_DIR, 'mcp.json');
const CURSOR_SKILLS = path.join(CURSOR_DIR, 'skills');

const CURSOR_MCP_GLOBAL = CURSOR_MCP;
const CURSOR_MCP_LEGACY = path.join(CURSOR_DIR, 'mcp.yaml');
const CURSOR_AGENTS_GLOBAL = path.join(CURSOR_DIR, 'agents');
const CURSOR_SKILLS_GLOBAL = path.join(CURSOR_DIR, 'skills');
const CURSOR_HOOKS_GLOBAL = path.join(CURSOR_DIR, 'hooks.json');
const CURSOR_CLI_CONFIG = path.join(CURSOR_DIR, 'cli-config.json');
const CURSOR_BOOTSTRAP_PATH = path.join(KONOHA_RUNTIME_SRC_DIR, 'cursor_bootstrap.js');

// Claude Code v2.1+ stores global MCP servers in ~/.claude.json (not settings.json).
// We write to BOTH for backward compatibility (legacy ~/.claude.yaml).

const CLAUDE_JSON = path.join(HOME, '.claude.json');
const CLAUDE_SETTINGS = path.join(HOME, '.claude', 'settings.json');
const CLAUDE_JSON_LEGACY = path.join(HOME, '.claude.yaml');

const COMMANDCODE_DIR = path.join(HOME, '.commandcode');
const COMMANDCODE_JSON = path.join(COMMANDCODE_DIR, 'mcp.json');

const OPENCODE_DIR = path.join(HOME, '.config', 'opencode');
const OPENCODE_CONFIG = path.join(OPENCODE_DIR, 'opencode.json');
const OPENCODE_LEGACY_DIR = path.join(HOME, '.opencode');
const OPENCODE_LEGACY_CONFIG = path.join(OPENCODE_LEGACY_DIR, 'config.json');

const CODEX_DIR = path.join(HOME, '.codex');
const CODEX_CONFIG = path.join(CODEX_DIR, 'config.toml');
const CODEX_AGENTS_MD = path.join(CODEX_DIR, 'AGENTS.md');
const CODEX_RULES_DIR = path.join(CODEX_DIR, 'rules');
const CODEX_RTK_RULE = path.join(CODEX_RULES_DIR, 'rtk.md');

const OMP_DIR = path.join(HOME, '.omp');
const OMP_AGENT_DIR = path.join(OMP_DIR, 'agent');
const OMP_MCP_CONFIG = path.join(OMP_AGENT_DIR, 'mcp.json');
const OMP_AGENTS_MD = path.join(OMP_AGENT_DIR, 'AGENTS.md');
const OMP_SKILLS = path.join(OMP_AGENT_DIR, 'skills');

const PI_DIR = path.join(HOME, '.pi');
const PI_AGENT_DIR = path.join(PI_DIR, 'agent');
const PI_MCP_CONFIG = path.join(PI_AGENT_DIR, 'mcp.json');
const PI_SETTINGS = path.join(PI_AGENT_DIR, 'settings.json');


type ModuleLoader = (specifier: string) => unknown;

const _srcModuleCache = new Map<string, unknown>();

/**
 * Load an `src/` module from a `bin/` module in either runtime layout.
 *
 * `bin/` compiles to `dist/bin/` while `src/` compiles to `dist/`, so a literal
 * `require('../../src/x')` becomes `dist/src/x` once compiled and fails. The
 * source tree is tried first, then the compiled sibling. Types stay at the call
 * site: `tsconfig.bin` cannot include `src/` without breaking its `rootDir`.
 */
function requireSrcModule<T = unknown>(relative: string): T {
  const cached = _srcModuleCache.get(relative);
  if (cached !== undefined) return cached as T;
  const candidates = [
    path.resolve(_physicalDir, '..', '..', 'src', relative),
    path.resolve(_physicalDir, '..', '..', relative),
    path.resolve(_physicalDir, '..', 'src', relative)
  ];
  const loader = require as ModuleLoader;
  for (const candidate of candidates) {
    try {
      const loaded = loader(candidate);
      _srcModuleCache.set(relative, loaded);
      return loaded as T;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code !== 'MODULE_NOT_FOUND') throw err;
    }
  }
  throw new Error(`src/${relative} is unreachable (tried ${candidates.join(', ')}); run \`pnpm build:ts\`.`);
}

export {
  requireSrcModule,
  // Base roots
  HOME,
  LIB_DIR,
  BIN_DIR,
  PROJECT_ROOT,
  // Core Konoha
  KONOHA,
  SKILLS_DB_DIR,
  SERVER_PATH,
  MIGRATE_PATH,
  MIGRATION_TIMEOUT_MS,
  INSTALLER_TIMEOUT_MS,
  INSTALL_BUILD_MIGRATE_TIMEOUT_MS,
  UI_PORT,
  GATEWAY_PORT,
  BRIDGE_PORT,
  NINE_ROUTER_PORT,
  DB_PATH,
  FINGERPRINT_PATH,
  BRIDGES_JSON_PATH,
  FILE_TOOLS_DIR,
  FILE_TOOLS_MCP_PATH,
  FILE_TOOLS_LAUNCHER_PATH,
  FILE_TOOLS_LAUNCHER_JS,
  FILE_TOOLS_PYTHON_CMD_FILE,
  FILE_TOOLS_NODE_PATH_FILE,
  TMP_DIR,
  FILE_TOOLS_ROUTER_PATH,
  FILE_TOOLS_PY_DIR,
  // Agent definitions
  AGENTS,
  AGENTS_SKILLS,
  USER_AGENTS_YAML_PATH,
  AGENTS_MD_PATH,
  // Templates
  SRC_DIR,
  TEMPLATES_DIR,
  DEFAULT_AGENTS_YAML_PATH,
  GEMINI_TEMPLATE_PATH,
  AGENTS_TEMPLATE_PATH,
  // Docs
  DOCS_DIR,
  DOCS_TEMPLATES_DIR,
  // Antigravity / Gemini
  GEMINI,
  GEMINI_MD_PATH,
  ANTIGRAVITY_CLI,
  ANTIGRAVITY_IDE,
  DEFAULT_SKILLS_DIRS,
  ANTIGRAVITY_AGENTS_GLOBAL,
  ANTIGRAVITY_CLI_GLOBAL,
  ANTIGRAVITY_IDE_GLOBAL,
  SETTINGS_PATH,
  SCHEMA_DIR,
  getAntigravityCliBrainDir,
  getAntigravityIdeBrainDir,
  ANTIGRAVITY_CLI_BRAIN,
  ANTIGRAVITY_IDE_BRAIN,
  GEMINI_CONFIG,
  MCP_CONFIG_PATH,
  HOOKS_PATH,
  GLOBAL_CLI_AGENTS_DIR,
  GLOBAL_IDE_AGENTS_DIR,
  GLOBAL_CONFIG_AGENTS_DIR,
  // Cursor
  CURSOR_DIR,
  CURSOR_MCP,
  CURSOR_SKILLS,
  CURSOR_MCP_GLOBAL,
  CURSOR_MCP_LEGACY,
  CURSOR_AGENTS_GLOBAL,
  CURSOR_SKILLS_GLOBAL,
  CURSOR_HOOKS_GLOBAL,
  CURSOR_CLI_CONFIG,
  CURSOR_BOOTSTRAP_PATH,
  // Claude Code
  CLAUDE_JSON,
  CLAUDE_SETTINGS,
  CLAUDE_JSON_LEGACY,
  // Command Code
  COMMANDCODE_DIR,
  COMMANDCODE_JSON,
  // OpenCode
  OPENCODE_DIR,
  OPENCODE_CONFIG,
  OPENCODE_LEGACY_DIR,
  OPENCODE_LEGACY_CONFIG,
  // Codex
  CODEX_DIR,
  CODEX_CONFIG,
  CODEX_AGENTS_MD,
  CODEX_RULES_DIR,
  CODEX_RTK_RULE,
  // OMP
  OMP_DIR,
  OMP_AGENT_DIR,
  OMP_MCP_CONFIG,
  OMP_AGENTS_MD,
  OMP_SKILLS,
  // Pi
  PI_DIR,
  PI_AGENT_DIR,
  PI_MCP_CONFIG,
  PI_SETTINGS,
  // Tool workers
  TOOL_WORKERS_DIR,
  DIST_SRC_DIR,
  DIST_BIN_DIR,
  DIST_TEMPLATES_DIR,
  resolveTemplatesDir,
  resolvePackagedSkillsDir,
};
