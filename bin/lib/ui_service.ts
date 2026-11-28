
import { messageOf } from './cli_types.js';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync } = require('child_process');
const { fileExists, ensureDir, checkPortActive: defaultCheckPortActive } = require('../../src/platform_utils');
const { C, header, log, info, success, warn, error } = require('./format');
const { UI_PORT, BIN_DIR, DIST_BIN_DIR } = require('./paths');
const { swallow } = require('../../src/swallowed_error');

function getCliEntryPath(): string {
  const distCli = DIST_BIN_DIR ? path.join(DIST_BIN_DIR, 'cli.js') : '';
  return distCli && fileExists(distCli) ? distCli : path.join(BIN_DIR, 'cli.js');
}

function unquoteToken(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function extractSystemdExecTokens(content: string): string[] {
  const line = content.split(/\r?\n/).find((l) => /^\s*ExecStart\s*=/.test(l));
  if (!line) return [];
  const raw = line.slice(line.indexOf('=') + 1).trim();
  const matches = raw.match(/(?:"[^"]*"|'[^']*'|\S+)/g) || [];
  return matches.map(unquoteToken);
}

function extractLaunchdProgramArgs(content: string): string[] {
  const blockMatch = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/i.exec(content);
  if (!blockMatch) return [];
  return [...blockMatch[1].matchAll(/<string>([\s\S]*?)<\/string>/gi)].map((m) => m[1].trim());
}

function detectStaleServiceUnitReason(content: string, platform = process.platform): string | null {
  if (!content || !content.trim()) return 'empty service definition';
  if (platform === 'linux') {
    const tokens = extractSystemdExecTokens(content);
    if (tokens.length < 4) return 'missing ExecStart command tokens';
    const [nodeBin, cliBin, subNs, subCmd] = tokens;
    if (!fileExists(nodeBin)) return `missing node binary (${nodeBin})`;
    if (!fileExists(cliBin)) return `missing cli entrypoint (${cliBin})`;
    if (subNs !== 'ui' || subCmd !== 'start') return `obsolete command "${subNs || ''} ${subCmd || ''}"`;
    return null;
  }
  if (platform === 'darwin') {
    const args = extractLaunchdProgramArgs(content);
    if (args.length < 4) return 'missing ProgramArguments tokens';
    const [nodeBin, cliBin, subNs, subCmd] = args;
    if (!fileExists(nodeBin)) return `missing node binary (${nodeBin})`;
    if (!fileExists(cliBin)) return `missing cli entrypoint (${cliBin})`;
    if (subNs !== 'ui' || subCmd !== 'start') return `obsolete command "${subNs || ''} ${subCmd || ''}"`;
    return null;
  }
  return null;
}

function getSystemdUserServicePath() {
  return path.join(os.homedir(), '.config', 'systemd', 'user', 'konoha-ui.service');
}

function getLaunchdPlistPath() {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.konoha.ui.plist');
}

function isSystemdAvailable() {
  if (process.platform !== 'linux') return false;
  try {
    const out = execSync('systemctl --user is-system-running || true', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
    return out === 'running' || out === 'degraded';
  } catch (_) {
    return false;
  }
}

function isLaunchdAvailable() {
  return process.platform === 'darwin';
}

function getSystemdStatus(serviceFile: string): Record<string, unknown> {
  if (!fileExists(serviceFile)) {
    return { type: 'systemd', installed: false, active: false, enabled: false };
  }
  try {
    const activeOut = execSync('systemctl --user is-active konoha-ui.service || true', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
    const enabledOut = execSync('systemctl --user is-enabled konoha-ui.service || true', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
    return {
      type: 'systemd',
      installed: true,
      active: activeOut === 'active',
      enabled: enabledOut === 'enabled',
      state: activeOut,
      path: serviceFile
    };
  } catch (_) {
    return { type: 'systemd', installed: true, active: false, enabled: false, path: serviceFile };
  }
}

function getLaunchdStatus(plistFile: string): Record<string, unknown> {
  if (!fileExists(plistFile)) {
    return { type: 'launchd', installed: false, active: false, enabled: false };
  }
  try {
    const listOut = execSync('launchctl list || true', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
    const loaded = listOut.includes('com.konoha.ui');
    return {
      type: 'launchd',
      installed: true,
      active: loaded,
      enabled: true,
      state: loaded ? 'active' : 'inactive',
      path: plistFile
    };
  } catch (_) {
    return { type: 'launchd', installed: true, active: false, enabled: false, path: plistFile };
  }
}

async function getServiceStatus(): Promise<Record<string, unknown>> {
  if (isSystemdAvailable()) return getSystemdStatus(getSystemdUserServicePath());
  if (isLaunchdAvailable()) return getLaunchdStatus(getLaunchdPlistPath());
  return { type: 'unsupported', installed: false, active: false, enabled: false };
}

function cmdUiServiceHelp() {
  log(`
${C.cyan}konoha service${C.reset} — Manage the Konoha Web UI as an operating-system background service

${C.bold}USAGE${C.reset}
  konoha service <subcommand> [options]

${C.bold}SUBCOMMANDS${C.reset}
  ${C.cyan}install${C.reset}     Install and enable Web UI as an OS user service (systemd on Linux, launchd on macOS)
  ${C.cyan}uninstall${C.reset}   Stop, disable, and remove the OS daemon service
  ${C.cyan}status${C.reset}      Show current OS daemon service state
  ${C.cyan}start${C.reset}       Start the OS daemon service
  ${C.cyan}stop${C.reset}        Stop the OS daemon service
  ${C.cyan}restart${C.reset}     Restart the OS daemon service

${C.bold}EXAMPLES${C.reset}
  konoha service install
  konoha service status
  konoha service restart
  konoha service uninstall
`);
}

function quoteSystemdToken(token: string): string {
  return /\s/.test(token) ? `"${token}"` : token;
}

function buildSystemdServiceUnit(nodePath: string, cliPath: string): string {
  return `[Unit]
Description=Konoha Web Configuration UI Daemon
After=network.target

[Service]
Type=simple
ExecStart=${quoteSystemdToken(nodePath)} ${quoteSystemdToken(cliPath)} ui start --port=${UI_PORT} --host=127.0.0.1 --no-open
Restart=always
RestartSec=3s
Environment=NODE_ENV=production

[Install]
WantedBy=default.target
`;
}

function buildLaunchdPlist(nodePath: string, cliPath: string, logPath: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.konoha.ui</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodePath}</string>
    <string>${cliPath}</string>
    <string>ui</string>
    <string>start</string>
    <string>--port=${UI_PORT}</string>
    <string>--host=127.0.0.1</string>
    <string>--no-open</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${logPath}</string>
  <key>StandardErrorPath</key>
  <string>${logPath}</string>
</dict>
</plist>
`;
}

function installSystemdService() {
  const userDir = path.join(os.homedir(), '.config', 'systemd', 'user');
  ensureDir(userDir);
  const servicePath = getSystemdUserServicePath();
  const unitContent = buildSystemdServiceUnit(process.execPath, getCliEntryPath());
  fs.writeFileSync(servicePath, unitContent, 'utf8');
  info(`Created systemd user service unit: ${servicePath}`);
  try {
    execSync('systemctl --user daemon-reload', { stdio: 'ignore' });
    execSync('systemctl --user enable konoha-ui.service', { stdio: 'ignore' });
    execSync('systemctl --user restart konoha-ui.service', { stdio: 'ignore' });
  } catch (e) {
    warn(`systemctl: ${messageOf(e)}`);
  }
  success('Konoha Web UI systemd user service installed and started successfully!');
  info(`URL: http://127.0.0.1:${UI_PORT}/`);
}

function installLaunchdService() {
  const agentsDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
  ensureDir(agentsDir);
  const plistPath = getLaunchdPlistPath();
  const logPath = path.join(os.homedir(), '.konoha', 'ui-service.log');
  const plistContent = buildLaunchdPlist(process.execPath, getCliEntryPath(), logPath);
  fs.writeFileSync(plistPath, plistContent, 'utf8');
  info(`Created launchd agent plist: ${plistPath}`);
  try {
    execSync(`launchctl load -w "${plistPath}"`, { stdio: 'ignore' });
  } catch (e) {
    warn(`launchctl load: ${messageOf(e)}`);
  }
  success('Konoha Web UI launchd daemon service installed and loaded successfully!');
  info(`URL: http://127.0.0.1:${UI_PORT}/`);
}

function uninstallSystemdService() {
  const servicePath = getSystemdUserServicePath();
  try { execSync('systemctl --user stop konoha-ui.service', { stdio: 'ignore' }); } catch (_) { /* non-fatal */ }
  try { execSync('systemctl --user disable konoha-ui.service', { stdio: 'ignore' }); } catch (_) { /* non-fatal */ }
  if (fileExists(servicePath)) {
    try { fs.unlinkSync(servicePath); } catch (_) { /* non-fatal */ }
  }
  try { execSync('systemctl --user daemon-reload', { stdio: 'ignore' }); } catch (_) { /* non-fatal */ }
  success('Konoha Web UI systemd user service uninstalled successfully.');
}

function uninstallLaunchdService() {
  const plistPath = getLaunchdPlistPath();
  try { execSync(`launchctl unload -w "${plistPath}"`, { stdio: 'ignore' }); } catch (_) { /* non-fatal */ }
  if (fileExists(plistPath)) {
    try { fs.unlinkSync(plistPath); } catch (_) { /* non-fatal */ }
  }
  success('Konoha Web UI launchd user service uninstalled successfully.');
}

function restartLaunchdService() {
  try {
    execSync('launchctl stop com.konoha.ui', { stdio: 'ignore' });
  } catch (_) { /* non-fatal */ }
  execSync('launchctl start com.konoha.ui', { stdio: 'inherit' });
}

function runLaunchdAction(action: string): void {
  try {
    if (action === 'restart') {
      restartLaunchdService();
    } else {
      execSync(`launchctl ${action} com.konoha.ui`, { stdio: 'inherit' });
    }
    success(`${action.charAt(0).toUpperCase() + action.slice(1)}ed com.konoha.ui`);
  } catch (e) {
    error(`${action}: ${messageOf(e)}`);
  }
}

function handleServiceAction(action: string, isLinux: boolean, isMac: boolean): void {
  if (isLinux) {
    try {
      execSync(`systemctl --user ${action} konoha-ui.service`, { stdio: 'inherit' });
      success(`${action.charAt(0).toUpperCase() + action.slice(1)}ed konoha-ui.service`);
    } catch (e) {
      error(`${action}: ${messageOf(e)}`);
    }
    return;
  }
  if (isMac) {
    runLaunchdAction(action);
    return;
  }
  error(`Service ${action} is supported on Linux and macOS.`);
}

async function renderServiceStatusView(
  isLinux: boolean,
  isMac: boolean,
  checkPortActive: (port: number) => Promise<boolean> | boolean
): Promise<void> {
  header('Konoha Web UI OS Daemon Service Status');
  const svc = await getServiceStatus();
  const portActive = await checkPortActive(UI_PORT);
  if (!svc.installed) {
    log(`  ${C.dim}○ NOT INSTALLED${C.reset}  OS daemon service unit is not registered.`);
    log(`    Supported platform: ${isLinux ? 'Linux (systemd --user)' : isMac ? 'macOS (launchd)' : process.platform}`);
    log(`    Run ${C.cyan}konoha service install${C.reset} to configure automatic startup on boot.`);
    log(`    Port ${UI_PORT} listener: ${portActive ? `${C.green}ACTIVE (manual/detached daemon)` : `${C.dim}INACTIVE`}${C.reset}\n`);
    return;
  }
  log(`  Platform:     ${String(svc.type).toUpperCase()}`);
  log(`  Unit File:    ${svc.path}`);
  log(`  State:        ${svc.active ? `${C.green}● ACTIVE (${svc.state})` : `${C.yellow}○ INACTIVE (${svc.state})`}${C.reset}`);
  log(`  Enabled:      ${svc.enabled ? `${C.green}YES (starts automatically on login/boot)` : `${C.yellow}NO`}${C.reset}`);
  log(`  Web URL:      ${portActive ? `${C.cyan}http://127.0.0.1:${UI_PORT}/ (READY)` : `${C.yellow}PORT ${UI_PORT} NOT RESPONDING`}${C.reset}\n`);
}

async function cmdUiService(args = [], checkPortActive = defaultCheckPortActive) {
  const subcommand = args[0];
  if (!subcommand || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
    cmdUiServiceHelp();
    return;
  }

  const isLinux = isSystemdAvailable();
  const isMac = isLaunchdAvailable();

  if (subcommand === 'status') {
    await renderServiceStatusView(isLinux, isMac, checkPortActive);
    return;
  }
  if (subcommand === 'install') {
    header('Installing Konoha Web UI OS Daemon Service');
    if (isLinux) installSystemdService();
    else if (isMac) installLaunchdService();
    else {
      error('OS daemon service installation is supported on Linux (systemd) and macOS (launchd).');
      log(`On Windows, use ${C.cyan}konoha ui start${C.reset} to run as a background daemon process.`);
      process.exitCode = 1;
      return;
    }
    return;
  }
  if (subcommand === 'uninstall') {
    header('Uninstalling Konoha Web UI OS Daemon Service');
    if (isLinux) uninstallSystemdService();
    else if (isMac) uninstallLaunchdService();
    else {
      error('OS daemon service uninstall is supported on Linux (systemd) and macOS (launchd).');
      process.exitCode = 1;
      return;
    }
    return;
  }
  if (['start', 'stop', 'restart'].includes(subcommand)) {
    handleServiceAction(subcommand, isLinux, isMac);
    return;
  }

  error(`Unknown service subcommand: ${subcommand}`);
  log(`Run ${C.cyan}konoha service help${C.reset} for usage.`);
  process.exitCode = 1;
}

function _reloadBestEffort(commands: string[]): void {
  for (const cmd of commands) {
    try {
      execSync(cmd, { stdio: 'ignore' });
    } catch (err) {
      swallow(err, `ui_service#${cmd.split(' ')[0]}`);
    }
  }
}

function repairInstalledServiceIfStale(options: { servicePath?: string; platform?: NodeJS.Platform; reload?: boolean } = {}): { repaired: boolean; reason?: string; path?: string } {
  const platform = options.platform || process.platform;
  const unitPath = options.servicePath || (platform === 'linux' ? getSystemdUserServicePath() : platform === 'darwin' ? getLaunchdPlistPath() : '');
  if (!unitPath || !fileExists(unitPath)) return { repaired: false };
  const raw = fs.readFileSync(unitPath, 'utf8');
  const reason = detectStaleServiceUnitReason(raw, platform);
  if (!reason) return { repaired: false, path: unitPath };

  const nodePath = process.execPath;
  const cliPath = getCliEntryPath();
  if (platform === 'linux') {
    fs.writeFileSync(unitPath, buildSystemdServiceUnit(nodePath, cliPath), 'utf8');
    if (options.reload !== false) {
      _reloadBestEffort(['systemctl --user daemon-reload', 'systemctl --user restart konoha-ui.service']);
    }
    return { repaired: true, reason, path: unitPath };
  }
  if (platform === 'darwin') {
    const logPath = path.join(os.homedir(), '.konoha', 'ui-service.log');
    fs.writeFileSync(unitPath, buildLaunchdPlist(nodePath, cliPath, logPath), 'utf8');
    if (options.reload !== false) {
      _reloadBestEffort([`launchctl unload -w "${unitPath}"`, `launchctl load -w "${unitPath}"`]);
    }
    return { repaired: true, reason, path: unitPath };
  }
  return { repaired: false };
}

export { getSystemdUserServicePath, getLaunchdPlistPath, isSystemdAvailable, isLaunchdAvailable, getServiceStatus, cmdUiServiceHelp, cmdUiService, detectStaleServiceUnitReason, repairInstalledServiceIfStale, buildSystemdServiceUnit };
