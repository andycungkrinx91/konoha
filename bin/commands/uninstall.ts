
/**
 * bin/commands/uninstall.js — Safe Removal of Konoha MCP Server Configurations.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");

const { HOME, PROJECT_ROOT, SKILLS_DB_DIR, MCP_CONFIG_PATH, GEMINI_MD_PATH, AGENTS_MD_PATH, UI_PORT } = require("../lib/paths");
const { C, log, info, warn, success, header } = require("../lib/format");
const { fileExists } = require("../lib/prompt");
const { registerHooks, unregisterPermissions } = require("../lib/runtime");

const cursorManager = require("../../src/cursor_manager");
const mcpClientsManager = require("../../src/mcp_clients_manager");
const piManager = require("../../src/pi_manager");
const antigravityManager = require("../../src/antigravity_manager");


function cmdUninstallHelp() {
  log(`
${C.cyan}konoha uninstall${C.reset} — Safely remove Konoha MCP server configuration

${C.bold}USAGE${C.reset}
  konoha uninstall [options]

${C.bold}OPTIONS${C.reset}
  ${C.cyan}--yes, -y${C.reset}  Non-interactive confirmation.

${C.bold}EXAMPLES${C.reset}
  konoha uninstall
`);
}

function _removeSingleServerFile(filePath: string): void {
  if (fs.statSync(filePath).isDirectory()) {
    fs.rmSync(filePath, { recursive: true, force: true, maxRetries: 3 });
    return;
  }
  try {
    fs.unlinkSync(filePath);
  } catch (_unlinkErr) {
    if (process.platform === 'win32') {
      try {
        fs.chmodSync(filePath, 0o666);
        fs.unlinkSync(filePath);
      } catch (_) { /* non-fatal best effort */ }
    }
  }
}

/** One Claude-style hook entry: a matcher with its commands. */
interface HookEntry {
  hooks?: HookEntry[];
  command?: string;
  [key: string]: unknown;
}

function cleanServerFiles(): void {
  if (!fileExists(SKILLS_DB_DIR)) return;
  const files = fs.readdirSync(SKILLS_DB_DIR);
  const preservedDbs = new Set<string>([
    'konoha.db', 'konoha.db-journal', 'konoha.db-wal', 'konoha.db-shm',
    'skills.db', 'skills.db-journal', 'skills.db-wal', 'skills.db-shm',
    '.vault_key', 'backups', 'outputs', 'data', 'logs'
  ]);
  files.forEach((file: string) => {
    if (preservedDbs.has(file)) return;
    const filePath = path.join(SKILLS_DB_DIR, file);
    try {
      _removeSingleServerFile(filePath);
    } catch (_) { /* non-fatal */ }
  });
  success(`Cleaned server files in: ${SKILLS_DB_DIR} (preserved konoha.db, .vault_key, and backups)`);
}

function cleanCommandCodeHooks(): void {
  const ccSettingsPath = path.join(HOME, '.commandcode', 'settings.json');
  if (!fileExists(ccSettingsPath)) return;
  try {
    const cfg = JSON.parse(fs.readFileSync(ccSettingsPath, 'utf-8'));
    if (!cfg.hooks || !Array.isArray(cfg.hooks.SessionStart)) return;
    const before = cfg.hooks.SessionStart.length;
    cfg.hooks.SessionStart = cfg.hooks.SessionStart.filter(
      (e: HookEntry) => !(e.hooks || []).some((h: HookEntry) => h.command && h.command.includes('workflow_reminder'))
    );
    if (cfg.hooks.SessionStart.length !== before) {
      fs.writeFileSync(ccSettingsPath, JSON.stringify(cfg, null, 2) + '\n');
      success('Removed Konoha workflow reminder from Command Code SessionStart hooks');
    }
  } catch (_) { /* non-fatal */ }
}

function cleanClaudeHooks(homeDir = HOME) {
  const claudeSettingsPath = path.join(homeDir, '.claude', 'settings.json');
  if (!fileExists(claudeSettingsPath)) return;
  try {
    const cfg = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf-8'));
    let changed = false;
    for (const eventName of ['UserPromptSubmit', 'SessionStart']) {
      if (!cfg.hooks || !Array.isArray(cfg.hooks[eventName])) continue;
      const before = cfg.hooks[eventName].length;
      cfg.hooks[eventName] = cfg.hooks[eventName].filter(
        (e: HookEntry) => !(e.hooks || []).some((h: HookEntry) => h.command && h.command.includes('workflow_reminder'))
      );
      const after = cfg.hooks[eventName].length;
      if (after === 0) delete cfg.hooks[eventName];
      if (after !== before) changed = true;
    }
    if (changed) {
      fs.writeFileSync(claudeSettingsPath, JSON.stringify(cfg, null, 2) + '\n');
      success('Removed Konoha workflow reminder from Claude Code hooks');
    }
  } catch (err: any) {
    require('../../src/swallowed_error').swallow(err, 'uninstall#cleanClaudeHooks');
    warn(`Could not clean Claude Code hooks: ${err && err.message ? err.message : String(err)}`);
  }
}

function removeShimIfTargetMatches(dir: string, name: string, konohaPrefix: string): void {
  const shimPath = path.join(dir, name);
  try {
    if (!fs.existsSync(shimPath) && !fs.lstatSync(shimPath).isSymbolicLink()) return;
    const st = fs.lstatSync(shimPath);
    if (st.isSymbolicLink()) {
      const target = path.resolve(dir, fs.readlinkSync(shimPath));
      if (
        target === path.join(SKILLS_DB_DIR, 'dist', 'bin', 'cli.js') ||
        target === path.join(SKILLS_DB_DIR, 'bin', 'cli.js')
      ) {
        fs.unlinkSync(shimPath);
        success(`Removed command shim: ${shimPath}`);
      }
    } else {
      const content = fs.readFileSync(shimPath, 'utf8');
      if (content.includes(konohaPrefix)) {
        fs.unlinkSync(shimPath);
        success(`Removed command shim: ${shimPath}`);
      }
    }
  } catch (_) { /* non-fatal */ }
}

function cleanGlobalShims(): void {
  try {
    const isWin = process.platform === 'win32';
    const homeDir = os.homedir();
    const shimDirs = new Set<string>();
    try {
      const npmCmd = isWin ? 'npm.cmd' : 'npm';
      const res = isWin
        ? spawnSync('npm.cmd config get prefix', { encoding: 'utf-8', timeout: 30000, shell: true, windowsHide: true })
        : spawnSync(npmCmd, ['config', 'get', 'prefix'], { encoding: 'utf-8', timeout: 30000 });
      const prefix = ((res.stdout || '') + '').trim().split(/\r?\n/).filter(Boolean).pop();
      if (prefix && fs.existsSync(prefix)) shimDirs.add(isWin ? prefix : path.join(prefix, 'bin'));
    } catch (_) { /* non-fatal */ }
    if (isWin) {
      const localAppData = process.env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
      shimDirs.add(path.join(localAppData, 'pnpm'));
    } else {
      shimDirs.add(path.join(homeDir, '.local', 'share', 'pnpm'));
      shimDirs.add(path.join(homeDir, 'Library', 'pnpm'));
      shimDirs.add(path.join(homeDir, '.local', 'bin'));
    }
    const konohaPrefix = SKILLS_DB_DIR + path.sep;
    for (const dir of shimDirs) {
      for (const name of ['konoha', 'konoha.cmd', 'konoha.ps1']) {
        removeShimIfTargetMatches(dir, name, konohaPrefix);
      }
    }
  } catch (_) { /* non-fatal */ }
}

function cleanMcpConfig(): void {
  if (!fileExists(MCP_CONFIG_PATH)) return;
  try {
    const config = JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, 'utf-8'));
    let updated = false;
    for (const srv of ['skills-db', 'semble', 'aislop', 'konoha-files', 'konoha']) {
      if (config.mcpServers && config.mcpServers[srv]) {
        delete config.mcpServers[srv];
        success(`Removed ${srv} from MCP config`);
        updated = true;
      }
    }
    if (updated) {
      fs.writeFileSync(MCP_CONFIG_PATH, JSON.stringify(config, null, 2) + '\n');
    }
  } catch {
    warn('Could not update MCP config');
  }
}

function restoreSingleMarkdown(mdPath: string, defaultHeader: string) {
  if (!fileExists(mdPath)) return;
  try {
    const { backupConfigFile } = require('../../src/config_backup_manager');
    backupConfigFile(mdPath, { client: 'antigravity', scope: 'global' });
    const cur = fs.readFileSync(mdPath, 'utf8');
    const stripped = cur.replace(/\n?<!-- KONOHA-START -->[\s\S]*?<!-- KONOHA-END -->\n?/g, '\n').trim();
    if (stripped && !stripped.startsWith(defaultHeader)) {
      fs.writeFileSync(mdPath, stripped + '\n', 'utf8');
      success(`Removed Konoha section from ${path.basename(mdPath)} (preserved user instructions)`);
    } else if (!stripped) {
      fs.writeFileSync(mdPath, '', 'utf8');
    }
  } catch (_) { /* non-fatal */ }
}

function restoreMarkdownFiles(): void {
  restoreSingleMarkdown(GEMINI_MD_PATH, '# Global Agent Instructions');
  restoreSingleMarkdown(AGENTS_MD_PATH, '# AGENTS.md — Multi-Agent Team Configuration');
}

function cleanOfficialSkills(): void {
  const pkgSkillsDir = fileExists(path.join(PROJECT_ROOT, 'src', 'templates', 'skills'))
    ? path.join(PROJECT_ROOT, 'src', 'templates', 'skills')
    : path.join(PROJECT_ROOT, '.agents', 'skills');
  const globalSkillsDir = path.join(HOME, '.agents', 'skills');
  if (!fileExists(pkgSkillsDir) || !fileExists(globalSkillsDir)) return;
  try {
    const files = fs.readdirSync(pkgSkillsDir, { withFileTypes: true });
    files.forEach((entry: { name: string; isDirectory: () => boolean; isFile: () => boolean }) => {
      const name = entry.name;
      const targetPath = path.join(globalSkillsDir, name);
      if (!fileExists(targetPath)) return;
      const isOfficial = (entry.isDirectory() && (name.endsWith('-skill') || name === 'konoha')) ||
                         (entry.isFile() && name.endsWith('-skill.md'));
      if (isOfficial) {
        fs.rmSync(targetPath, { recursive: true, force: true });
        success(`Removed official skill: ${targetPath}`);
      }
    });
  } catch (_) { /* non-fatal */ }
}

async function cmdUninstall(args: string[] = []): Promise<void> {
  if (args && (args.includes('help') || args.includes('--help') || args.includes('-h'))) {
    cmdUninstallHelp();
    return;
  }
  header('🗑️  Uninstalling Konoha MCP');

  try {
    const { cmdUiStop } = require('../lib/ui_commands');
    await cmdUiStop([`--port=${UI_PORT}`]);
  } catch (_) { /* non-fatal best effort */ }

  cleanServerFiles();

  if (fileExists(piManager.PI_MCP_CONFIG)) {
    if (piManager.removePiMcp(true)) {
      success('Removed Konoha MCP servers from Pi (pi.dev) config');
    } else {
      warn('Could not update Pi (pi.dev) MCP config');
    }
  }
  piManager.removePiRtkRule(true);
  piManager.removePiContract(true);

  cleanCommandCodeHooks();
  cleanClaudeHooks();
  cleanGlobalShims();
  cleanMcpConfig();
  restoreMarkdownFiles();
  cleanOfficialSkills();

  log('');
  success('Konoha MCP uninstalled.');
  info('Your custom skills in ~/.agents/skills/ are untouched.');

  try {
    cursorManager.removeCursorConfig(true);
    success('Removed Konoha entries from ~/.cursor/ (MCP, subagents, hooks)');
  } catch {
    warn('Could not fully clean Cursor configuration');
  }

  try {
    mcpClientsManager.removeClaudeCodeConfig(true);
    success('Removed Konoha entries from Claude Code global MCP config (when present)');
  } catch {
    warn('Could not fully clean Claude Code configuration');
  }

  try {
    registerHooks(true, false);
    unregisterPermissions(true);
    antigravityManager.removeAntigravityAgents(true);
    success('Removed Konoha entries from Antigravity (hooks, permissions, subagents)');
  } catch {
    warn('Could not fully clean Antigravity configuration');
  }
}



export { cmdUninstall, cmdUninstallHelp, cleanServerFiles, cleanClaudeHooks };
