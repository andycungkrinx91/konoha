
/**
 * bin/commands/status.js — Installation Health, Database Metrics & Integration Status.
 *
 * Reports:
 * - Core runtime files (server.js, migrate.js, konoha.db, mcp_config.json)
 * - SQLite database metrics (total skills, FTS index, size)
 * - Web UI listener status and bound port
 * - Client integrations (Antigravity, Cursor, Claude Code, Command Code, OpenCode, Codex)
 * - Scanned skills directories
 */


const fs = require('fs');
const path = require('path');

const {
  HOME,
  SKILLS_DB_DIR,
  SERVER_PATH,
  MIGRATE_PATH,
  DB_PATH,
  MCP_CONFIG_PATH,
  GEMINI_MD_PATH,
  AGENTS_MD_PATH
} = require('../lib/paths');

const {
  C,
  log,
  warn,
  success,
  header,
  drawLogo,
  drawBox,
  applyGradient,
  CHIDORI_THEME,
  FIRE_THEME,
  LEAF_THEME,
  NINJA_THEME,
  sectionTitle,
  drawIntegrationRow,
  drawTable,
  gradientStatusCell,
  computeTableWidths,
  RASENGAN_THEME
} = require('../lib/format');
const { resolveInstalledVersion, checkVersionUpdateStatus } = require('../lib/upgrade_registry') as {
  resolveInstalledVersion: () => string;
  checkVersionUpdateStatus: (opts?: Record<string, unknown>) => Promise<VersionUpdateStatus>;
};

interface VersionUpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  checkedAt: string | null;
  source: string;
  upgradeCommand: string;
}

const { fileExists } = require('../lib/prompt');

let cachedRuntime: { detectSkillsDirs: () => Array<{ path: string; count: number }> } | null = null;
function getDetectSkillsDirs(): Array<{ path: string; count: number }> {
  if (!cachedRuntime) cachedRuntime = require('../lib/runtime');
  return cachedRuntime!.detectSkillsDirs();
}

function cmdStatusHelp() {
  log(`
${C.cyan}konoha status${C.reset} — Check installation health, database size, and loaded skills

${C.bold}USAGE${C.reset}
  konoha status [--no-check | --refresh]

${C.bold}EXAMPLES${C.reset}
  konoha status
  konoha status --no-check
`);
}


function printEnvFilesSection(nodeInfo: string): void {
  const checks = [
    { label: 'Server File', path: SERVER_PATH },
    { label: 'Migration Script', path: MIGRATE_PATH },
    { label: 'Database File', path: DB_PATH },
    { label: 'MCP Configuration', path: MCP_CONFIG_PATH },
    { label: 'GEMINI Instructions', path: GEMINI_MD_PATH },
    { label: 'AGENTS Definition', path: AGENTS_MD_PATH },
  ];

  sectionTitle('Environment & Files:', LEAF_THEME);
  const envHeaders = ['Resource / Path', 'Status', 'Size', 'Location'];
  const envAligns = ['left', 'left', 'right', 'left'];
  const envRows = [['Node.js', 'ACTIVE', '-', nodeInfo]];
  const envRowColors = [['', '', '', '']];

  checks.forEach(check => {
    if (fileExists(check.path)) {
      const stats = fs.statSync(check.path);
      const sizeStr = `${(stats.size / 1024).toFixed(1)} KB`;
      const displayPath = check.path.replace(HOME, '~');
      envRows.push([check.label, 'EXISTS', sizeStr, displayPath]);
      envRowColors.push(['', '', '', '']);
    } else {
      envRows.push([check.label, 'MISSING', '-', check.path]);
      envRowColors.push(['', '', '', '']);
    }
  });

  const envWidths = computeTableWidths(envHeaders, envRows, {
    minWidths: [14, 8, 8, 36],
    maxWidths: [24, 10, 12, 64]
  });
  drawTable(envHeaders, envWidths, envAligns, envRows, envRowColors, LEAF_THEME, {
    columnFormatters: [
      (cell: string) => applyGradient(cell.trimEnd(), NINJA_THEME, 0.9) + cell.slice(cell.trimEnd().length),
      gradientStatusCell,
      (cell: string) => applyGradient(cell, CHIDORI_THEME, 0.8),
      (cell: string) => applyGradient(cell, CHIDORI_THEME, 0.7)
    ]
  });
}

function printClientStatusRow(name: string, configPath: string, isHealthy: unknown, mcpConfigExists: unknown, isInstalled: unknown = true): void {
  isHealthy = Boolean(isHealthy);
  mcpConfigExists = Boolean(mcpConfigExists);
  isInstalled = isInstalled !== false;
  if (!isInstalled) {
    log(`  ${C.dim}•${C.reset} ${C.bold}${name}${C.reset} ${C.dim}(SKIPPED — client not installed)${C.reset}`);
    log(`     Config Path: ${C.dim}Not applicable${C.reset}\n`);
    return;
  }
  const mark = isHealthy ? `${C.green}✔${C.reset}` : `${C.red}✖${C.reset}`;
  log(`  ${mark} ${C.bold}${name}${C.reset}`);
  log(`     Config Path: ${mcpConfigExists ? C.dim + configPath + C.reset : C.yellow + 'Not found/Not configured' + C.reset}`);
  if (mcpConfigExists) {
    log(`     Status:      ${isHealthy ? C.green + 'Healthy (Konoha MCP Registered)' + C.reset : C.red + 'Missing Konoha MCP' + C.reset}`);
    if (isHealthy) {
      log(`     Command:     ${C.dim}cmd: node ${path.join(SKILLS_DB_DIR, 'dist', 'src', 'file_tools_launcher.js')}${C.reset}`);
    }
  }
  log('');
}

/** The client status record every integration probe returns. */
interface ClientStatus {
  mcpSkillsDb?: boolean;
  mcpConfigExists?: boolean;
  isHealthy?: boolean;
  [key: string]: unknown;
}
interface AgentRow {
  name: string;
  icon?: string;
  skills?: string[];
  title?: string;
}

interface ClientOverviewBundle {
  agyStatus: ClientStatus;
  cursorStatus: ClientStatus;
  cursorInstalled: boolean;
  claudeStatus: ClientStatus;
  cmdStatus: ClientStatus;
  openCodeStatus: ClientStatus;
  codexStatus: ClientStatus;
  piStatus: ClientStatus;
  ompStatus: ClientStatus;
}

function printClientOverview(statuses: ClientOverviewBundle): void {
  const {
    agyStatus,
    cursorStatus,
    cursorInstalled,
    claudeStatus,
    cmdStatus,
    openCodeStatus,
    codexStatus,
    piStatus,
    ompStatus
  } = statuses;
  sectionTitle('MCP Integrations:', RASENGAN_THEME);
  log(`  ${C.bold}${applyGradient('1. 🔌 MCP Clients Configuration', RASENGAN_THEME)}${C.reset}`);
  log(`  Auto-setup bridges Konoha directly into IDE and CLI configuration files.\n`);

  printClientStatusRow('Antigravity IDE / CLI', '~/.gemini/config/mcp_config.json', agyStatus.mcpSkillsDb, agyStatus.mcpConfigExists);
  printClientStatusRow('Cursor IDE / CLI', '~/.cursor/mcp.json', cursorStatus.mcpKonoha, cursorStatus.mcpGlobal, cursorInstalled);
  printClientStatusRow('Claude Code CLI', '~/.claude.json', claudeStatus.mcpKonoha, claudeStatus.globalConfig, claudeStatus.installed);
  printClientStatusRow('OpenCode IDE', '~/.config/opencode/opencode.json', openCodeStatus.mcpKonoha, openCodeStatus.configExists, openCodeStatus.installed);
  printClientStatusRow('Command Code CLI', '~/.commandcode/mcp.json', cmdStatus.mcpKonoha, cmdStatus.globalConfig, cmdStatus.installed);
  printClientStatusRow('Codex IDE / CLI', '~/.codex/config.toml', codexStatus.mcpKonoha, codexStatus.configExists, codexStatus.installed);
  printClientStatusRow('Pi (pi.dev)', '~/.pi/agent/mcp.json', piStatus.mcpKonoha && piStatus.adapterInstalled && piStatus.rtkRuleDeployed, piStatus.adapterInstalled, piStatus.installed);
  printClientStatusRow('OMP Agent', '~/.omp/agent/mcp.json', ompStatus.mcpKonoha, ompStatus.configExists, ompStatus.installed);
}

function printIdeDetailsSection(
  agyStatus: ClientStatus,
  cursorStatus: ClientStatus,
  claudeStatus: ClientStatus,
  cursorInstalled: boolean
): void {
  sectionTitle('Antigravity IDE/CLI Integrations:', NINJA_THEME);
  drawIntegrationRow('~/.gemini/config/mcp_config.json', agyStatus.mcpSkillsDb, agyStatus.mcpConfigExists ? 'konoha + aislop' : 'not configured', NINJA_THEME);
  const schemasCount = Number(agyStatus.schemasCount) || 0;
  drawIntegrationRow('Antigravity MCP schemas', schemasCount >= 7, `${schemasCount} in ~/.gemini/antigravity-cli/mcp/konoha/`, NINJA_THEME);
  drawIntegrationRow('Sanitize Hook config', agyStatus.hasHooks, agyStatus.hasHooks ? 'sanitize hooks active' : 'hooks missing', NINJA_THEME);
  drawIntegrationRow('RTK (Token Killer)', agyStatus.rtkInstalled, agyStatus.rtkInstalled ? 'rtk binary available — rules deployed to antigravity-cli/ide' : 'RTK not installed', NINJA_THEME);

  if (cursorInstalled) {
    sectionTitle('Cursor IDE/CLI Integrations:', NINJA_THEME);
    drawIntegrationRow('~/.cursor/mcp.json', cursorStatus.mcpSkillsDb, cursorStatus.mcpGlobal ? 'konoha + aislop' : 'not configured', NINJA_THEME);
    const cursorSkills = Number(cursorStatus.skillsGlobal) || 0;
    drawIntegrationRow('Cursor skills', cursorSkills > 0, `${cursorSkills} indexed from ~/.agents/skills/; Cursor uses Konoha MCP content`, NINJA_THEME);
    drawIntegrationRow('CLI permissions', cursorStatus.cliPermissions, cursorStatus.cliPermissions ? 'MCP auto-allow configured' : 'run konoha init', NINJA_THEME);
    drawIntegrationRow('sessionStart hook', cursorStatus.hooks, cursorStatus.hooks ? 'auto-bootstrap on session' : 'not registered', NINJA_THEME);
    drawIntegrationRow('RTK (Token Killer)', cursorStatus.rtkInstalled && cursorStatus.rtkRuleDeployed, cursorStatus.rtkInstalled ? (cursorStatus.rtkRuleDeployed ? 'rtk rule deployed to ~/.cursor/rules/' : 'rtk rule not deployed') : 'RTK not installed', NINJA_THEME);
  } else {
    log(`\n  ${applyGradient('Cursor:', CHIDORI_THEME, 0.85)} ${applyGradient('not installed — skipped', CHIDORI_THEME, 0.6)}`);
  }

  if (claudeStatus.installed) {
    sectionTitle('Claude Code Integrations:', NINJA_THEME);
    const claudeOk = claudeStatus.mcpSkillsDb && claudeStatus.permissionsAllowed;
    drawIntegrationRow('~/.claude.json', claudeOk, claudeStatus.permissionsAllowed ? 'konoha + aislop' : 'konoha + aislop (permissions missing)', NINJA_THEME);
    drawIntegrationRow('RTK (Token Killer)', claudeStatus.rtkInstalled && claudeStatus.rtkRuleDeployed, claudeStatus.rtkInstalled ? (claudeStatus.rtkRuleDeployed ? 'rtk rule deployed to ~/.claude/rules/' : 'rtk rule not deployed') : 'RTK not installed', NINJA_THEME);
  } else {
    log(`\n  ${applyGradient('Claude Code:', CHIDORI_THEME, 0.85)} ${applyGradient('not installed', CHIDORI_THEME, 0.6)}`);
  }
}

function printRemainingClientsSection(statuses: Pick<ClientOverviewBundle, 'openCodeStatus' | 'cmdStatus' | 'codexStatus' | 'piStatus' | 'ompStatus'>) {
  const { openCodeStatus, cmdStatus, codexStatus, piStatus, ompStatus } = statuses;
  if (openCodeStatus.installed) {
    sectionTitle('OpenCode Integrations:', NINJA_THEME);
    drawIntegrationRow(openCodeStatus.configPath || '~/.config/opencode/opencode.json', openCodeStatus.mcpKonoha, 'konoha + aislop', NINJA_THEME);
    drawIntegrationRow('RTK (Token Killer)', openCodeStatus.rtkRuleDeployed, openCodeStatus.rtkRuleDeployed ? 'rtk rule deployed to ~/.config/opencode/rules/' : 'rtk rule not deployed', NINJA_THEME);
  }

  if (cmdStatus.installed) {
    sectionTitle('Command Code Integrations:', NINJA_THEME);
    drawIntegrationRow('~/.commandcode/mcp.json', cmdStatus.mcpKonoha, 'konoha + aislop', NINJA_THEME);
    drawIntegrationRow('RTK (Token Killer)', cmdStatus.rtkRuleDeployed, cmdStatus.rtkRuleDeployed ? 'rtk rule deployed to ~/.commandcode/rules/' : 'rtk rule not deployed', NINJA_THEME);
  }

  if (codexStatus.installed) {
    sectionTitle('Codex Integrations:', NINJA_THEME);
    drawIntegrationRow(codexStatus.configPath || '~/.codex/config.toml', codexStatus.mcpKonoha, 'konoha + aislop', NINJA_THEME);
    drawIntegrationRow('RTK (Token Killer)', codexStatus.rtkRuleDeployed, codexStatus.rtkRuleDeployed ? 'rtk rule deployed to ~/.codex/rules/' : 'rtk rule not deployed', NINJA_THEME);
  }

  if (piStatus.installed) {
    sectionTitle('Pi (pi.dev) Integrations:', NINJA_THEME);
    drawIntegrationRow(piStatus.configPath || '~/.pi/agent/mcp.json', piStatus.mcpKonoha, 'konoha + aislop', NINJA_THEME);
  }

  if (ompStatus.installed) {
    sectionTitle('OMP Integrations:', NINJA_THEME);
    drawIntegrationRow(ompStatus.configPath || '~/.omp/agent/mcp.json', ompStatus.mcpKonoha, 'konoha + aislop', NINJA_THEME);
    drawIntegrationRow('Konoha Contract', ompStatus.contractDeployed, ompStatus.contractDeployed ? 'contract deployed to ~/.omp/agent/AGENTS.md' : 'contract not deployed', NINJA_THEME);
  }

  if (fileExists(GEMINI_MD_PATH)) {
    try {
      const content = fs.readFileSync(GEMINI_MD_PATH, 'utf-8');
      const hasSkillsDb = content.includes('find_skill');
      drawIntegrationRow('GEMINI.md instructions', hasSkillsDb, hasSkillsDb ? 'skills-db active' : 'not found', LEAF_THEME);
    } catch (err) { require('@konoha/kernel').swallow(err, 'status#readGeminiMd'); }
  }
}

function printSubagentsTable() {
  sectionTitle('Subagents (Naruto Ninja Ranks):', NINJA_THEME);
  const agents = require('../../src/agent_manager').loadAgents(false, true);
  const iconMap: Record<string, string> = { 'genin': '🍃', 'chunin': '📜', 'jonin': '🛡️', 'anbu': '👥', 'tokubetsu-jonin': '🎯', 'kage': '🌀', 'sannin': '✧', 'akatsuki': '☁', 'yamanaka': '❖' };
  const subHeaders = ['Rank / Name', 'Skills Configuration'];
  const subAligns = ['left', 'left'];
  const subRows: string[][] = [];
  const subRowColors: string[][] = [];

  agents.forEach((a: AgentRow) => {
    const icon = a.icon || iconMap[a.name] || '👤';
    const displayName = `${icon} ${a.name.charAt(0).toUpperCase() + a.name.slice(1)}`;
    const activeSkills = a.skills && a.skills.length > 0
      ? (a.skills.length > 6 ? `${a.skills.slice(0, 6).join(', ')} (+${a.skills.length - 6} more)` : a.skills.join(', '))
      : 'None';
    subRows.push([displayName, activeSkills]);
    subRowColors.push(['', '']);
  });

  const subWidths = computeTableWidths(subHeaders, subRows, { minWidths: [18, 24], maxWidths: [24, 48] });
  drawTable(subHeaders, subWidths, subAligns, subRows, subRowColors, NINJA_THEME, {
    columnFormatters: [
      (cell: string) => applyGradient(cell.trimEnd(), NINJA_THEME, 0.92) + cell.slice(cell.trimEnd().length),
      (cell: string) => applyGradient(cell, CHIDORI_THEME, 0.85)
    ]
  });
}

function printDatabaseStats() {
  sectionTitle('Database Stats:', LEAF_THEME);
  if (!fileExists(DB_PATH)) {
    return log(`    ${C.yellow}⚠${C.reset} Database not found. Run "konoha init" to build database.`);
  }
  try {
    const { getDbStats } = require('@konoha/kernel');
    const stats = getDbStats(DB_PATH);
    if (stats.error) {
      log(`    ${C.yellow}⚠${C.reset} Database error: ${stats.error}`);
    } else {
      success('SQLite FTS5 database is healthy:');
      const statRows = [
        ['Total Entries', String(stats.total)],
        ['Unique Skills', String(stats.skills)],
        ['Reference Files', String(stats.refs)],
        ['Indexed size', `${(stats.bytes / 1024).toFixed(1)} KB`]
      ];
      const statHeaders = ['Metric', 'Value'];
      const statWidths = computeTableWidths(statHeaders, statRows, { minWidths: [16, 12] });
      drawTable(statHeaders, statWidths, ['left', 'left'], statRows, [], LEAF_THEME, {
        columnFormatters: [
          (cell: string) => applyGradient(cell, CHIDORI_THEME, 0.85),
          (cell: string) => applyGradient(cell, LEAF_THEME, 0.95)
        ]
      });
    }
  } catch {
    log(`    ${C.yellow}⚠${C.reset} Could not read database stats.`);
  }
}

function printSkillsDirectories() {
  sectionTitle('Skills Directories:', LEAF_THEME);
  const skillsDirs = getDetectSkillsDirs();
  if (skillsDirs.length > 0) {
    const dirRows = skillsDirs.map((s: { path: string; count: number }) => [s.path.replace(HOME, '~'), `${s.count} skills`]);
    const dirHeaders = ['Path', 'Count'];
    const dirWidths = computeTableWidths(dirHeaders, dirRows, { minWidths: [24, 10] });
    drawTable(dirHeaders, dirWidths, ['left', 'left'], dirRows, [], LEAF_THEME, {
      columnFormatters: [
        (cell: string) => applyGradient(cell, CHIDORI_THEME, 0.8),
        (cell: string) => applyGradient(cell, LEAF_THEME, 0.95)
      ]
    });
  } else {
    warn('No skills directories found');
  }
}

function printActiveWorkflowTasksSection() {
  sectionTitle('Active Workflow Visibility (Plan / Brief / Todo):', LEAF_THEME);
  if (!fileExists(DB_PATH)) {
    log(`    ${C.dim}No database initialized yet.${C.reset}`);
    return;
  }
  try {
    const sdlcManager = require('../../src/workflow/kage-reviewer/sdlc_manager');
    const { loadWorkflowStatus } = require('../../src/mcp/workflow_common');
    const recent = sdlcManager.listTasks({ limit: 5 }, DB_PATH) as Array<Record<string, any>>;
    if (!recent || recent.length === 0) {
      log(`    ${C.dim}No workflow tasks recorded.${C.reset}`);
      return;
    }
    const headers = ['Task ID', 'Phase', 'Plan', 'Brief', 'Todos'];
    const rows: string[][] = [];
    for (const t of recent) {
      const ev = t.evidence && typeof t.evidence === 'object' ? t.evidence : {};
      const dir = typeof ev.task_dir === 'string' && ev.task_dir ? ev.task_dir : t.project_path;
      const wf = dir && fileExists(path.join(String(dir), 'status.json')) ? (loadWorkflowStatus(String(dir)) || {}) : {};
      const hasPlan = Boolean((typeof wf.plan === 'string' && wf.plan.trim()) || (typeof ev.plan === 'string' && ev.plan.trim()));
      const hasBrief = Boolean((wf.brief && typeof wf.brief === 'object') || (ev.brief && typeof ev.brief === 'object'));
      const todos = Array.isArray(wf.tasks) ? wf.tasks : (Array.isArray(ev.tasks) ? ev.tasks : []);
      const done = todos.filter((x: Record<string, unknown>) => x && (x.status === 'completed' || x.status === 'done')).length;
      rows.push([
        String(t.id || ''),
        String(wf.phase || t.status || 'draft'),
        hasPlan ? 'yes' : 'no',
        hasBrief ? 'yes' : 'no',
        `${done}/${todos.length}`
      ]);
    }
    const widths = computeTableWidths(headers, rows, { minWidths: [14, 10, 6, 7, 7] });
    drawTable(headers, widths, ['left', 'left', 'left', 'left', 'left'], rows, [], LEAF_THEME, {
      columnFormatters: [
        (c: string) => applyGradient(c, CHIDORI_THEME, 0.9),
        (c: string) => applyGradient(c, LEAF_THEME, 0.9),
        (c: string) => c,
        (c: string) => c,
        (c: string) => c
      ]
    });
  } catch {
    log(`    ${C.dim}Workflow task visibility unavailable.${C.reset}`);
  }
}

function printVersionUpdateSection(updateStatus: VersionUpdateStatus): void {
  sectionTitle('CLI Version & Updates:', CHIDORI_THEME);
  const currentLabel = `v${String(updateStatus.currentVersion).replace(/^v+/, '')}`;
  if (updateStatus.updateAvailable && updateStatus.latestVersion) {
    const latestLabel = `v${String(updateStatus.latestVersion).replace(/^v+/, '')}`;
    warn(`Update available: ${currentLabel} -> ${latestLabel}`);
    drawBox('🔔 Update Available', [
      `Installed: ${currentLabel}   Latest: ${latestLabel} (source: ${updateStatus.source})`,
      `Run "${updateStatus.upgradeCommand}" to update manually (auto-upgrade is disabled).`
    ], FIRE_THEME);
    return;
  }
  if (updateStatus.latestVersion) {
    const latestLabel = `v${String(updateStatus.latestVersion).replace(/^v+/, '')}`;
    success(`Installed ${currentLabel} — up to date (latest ${latestLabel}, source: ${updateStatus.source}).`);
    return;
  }
  log(`  ${C.bold}Installed:${C.reset} ${C.green}${currentLabel}${C.reset} ${C.dim}(update check: ${updateStatus.source})${C.reset}`);
}

async function cmdStatus(args: string[] = []): Promise<void> {
  if (args && (args.includes('help') || args.includes('--help') || args.includes('-h'))) {
    cmdStatusHelp();
    return;
  }
  const currentVersion = resolveInstalledVersion();
  const bypassCache = args.includes('--refresh');
  const versionCheckPromise = checkVersionUpdateStatus({
    currentVersion,
    allowNetwork: !args.includes('--no-check'),
    bypassCache,
    forceRemote: bypassCache,
    timeoutMs: 1500
  });

  drawLogo(false);
  header('📋 Konoha MCP Status');

  const nodeVersion = process.version;
  const nodeInfo = `${nodeVersion} (${process.execPath})`;
  printEnvFilesSection(nodeInfo);

  const antigravityManager = require('../../src/antigravity_manager');
  const cursorManager = require('../../src/cursor_manager');
  const mcpClientsManager = require('../../src/mcp_clients_manager');
  const opencodeManager = require('../../src/opencode_manager');
  const codexManager = require('../../src/codex_manager');
  const piManager = require('../../src/pi_manager');
  const ompManager = require('../../src/omp_manager');

  const agyStatus = antigravityManager.getAntigravityStatus();
  const cursorStatus = cursorManager.getCursorStatus();
  const cursorInstalled = Boolean(cursorManager.isCursorInstalled());
  const claudeStatus = mcpClientsManager.getClaudeCodeStatus();
  const cmdStatusCode = mcpClientsManager.getCommandCodeStatus();
  const openCodeStatus = opencodeManager.getOpenCodeStatus();
  const codexStatus = codexManager.getCodexStatus();
  const piStatus = piManager.getPiStatus() as ClientStatus;
  const ompStatus = ompManager.getOmpStatus() as ClientStatus;

  printClientOverview({
    agyStatus,
    cursorStatus,
    cursorInstalled,
    claudeStatus,
    cmdStatus: cmdStatusCode,
    openCodeStatus,
    codexStatus,
    piStatus,
    ompStatus
  });
  printIdeDetailsSection(agyStatus, cursorStatus, claudeStatus, cursorInstalled);
  printRemainingClientsSection({
    openCodeStatus,
    cmdStatus: cmdStatusCode,
    codexStatus,
    piStatus,
    ompStatus
  });
  printSubagentsTable();
  printDatabaseStats();
  printActiveWorkflowTasksSection();
  printSkillsDirectories();
  const updateStatus = await versionCheckPromise;
  printVersionUpdateSection(updateStatus);
  log('');
}


export { cmdStatus, cmdStatusHelp };
