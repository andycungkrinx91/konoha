'use strict';

/**
 * src/workflow/akatsuki/lab.ts
 *
 * Isolated sandbox lifecycle and containment management for Akatsuki Red-Team operations.
 */

import * as childProcess from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { resolveDomainRepoRoot } from '../../repo_root.js';
import * as labDb from './lab_db';

export interface CommandRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export type LabRunner = (cmd: string, args: string[], execOptions?: { timeout?: number; platform?: string }) => CommandRunResult;

export interface LabStatusResult {
  exists: boolean;
  running: boolean;
  network_isolated: boolean;
  bridge?: string | null;
  ips?: string[];
  details: string;
}

export interface LabOptions {
  runner?: LabRunner;
  platform?: string;
  platformEngine?: 'lxc' | 'docker' | null;
  engine?: 'lxc' | 'docker' | null;
  timeout?: number;
  profile?: string;
  mockLabStatus?: LabStatusResult;
  skip_container_precheck?: boolean;
  auto_provision?: boolean;
  mockExecResult?: CommandRunResult;
  mockCleanupResult?: { cleanup_confirmed: boolean; engine?: string | null; message: string };
  mockProvisionResult?: { ok: boolean; status?: string; error?: string; lab_name?: string; engine?: string | null; network_isolated?: boolean };
  mockStopResult?: { ok: boolean; status: string; lab_name: string; engine: string | null };
  [key: string]: unknown;
}

function resolveAkatsukiTemplate(...segments: string[]): string {
  const root = resolveDomainRepoRoot();
  for (const base of [
    path.join(root, 'src', 'templates', 'akatsuki_lab'),
    path.join(root, 'templates', 'akatsuki_lab'),
    path.join(__dirname, '..', '..', 'templates', 'akatsuki_lab'),
    path.join(__dirname, '..', '..', '..', 'src', 'templates', 'akatsuki_lab')
  ]) {
    const candidate = path.join(base, ...segments);
    if (fs.existsSync(candidate)) return candidate;
  }
  return path.join(root, 'src', 'templates', 'akatsuki_lab', ...segments);
}

const DEFAULT_LAB_NAME = 'akatsuki-lab';
const DECLINE_NO_ENGINE = 'Declined: LXC/Docker not installed on this machine.';
const HOST_EXECUTION_DENIED_REASON = 'Red-team operations are strictly DENIED from direct host execution. Isolated akatsuki-lab sandbox required.';
const INVALID_LAB_NAME_REASON = 'Invalid lab identity. Red-team sandbox requires lab name "akatsuki-lab".';

function getRequiredEngine(platform: string = process.platform): 'lxc' | 'docker' | null {
  if (platform === 'linux') return 'lxc';
  if (platform === 'win32' || platform === 'darwin') return 'docker';
  return null;
}

function _labChildEnv(): NodeJS.ProcessEnv {
  const labDbMod = require('./lab_db') as typeof labDb;
  return { ...process.env, KONOHA_DB_PATH: labDbMod.getLabDbPath() };
}

function _seedLabKaliTools(conn: labDb.LabDbConnection): void {
  const existing = conn.prepare('SELECT COUNT(*) AS count FROM kali_tools').get() as { count?: number } | undefined;
  if (existing && (existing.count || 0) > 0) return;
  let catalog: Array<{ id?: string; slug?: string; name?: string; package?: string; category?: string; description?: string; url?: string }> = [];
  try {
    catalog = JSON.parse(fs.readFileSync(resolveAkatsukiTemplate('kali_tools.json'), 'utf8')) as typeof catalog;
  } catch (_) {
    return;
  }
  if (!Array.isArray(catalog) || catalog.length === 0) return;
  const insert = conn.prepare(
    'INSERT OR REPLACE INTO kali_tools (id, slug, name, package, category, description, url) VALUES (?,?,?,?,?,?,?)'
  );
  for (const t of catalog) {
    if (!t || !t.id) continue;
    insert.run(
      t.id, t.slug || t.id, t.name || t.slug || t.id, t.package || null,
      t.category || null, t.description || null, t.url || null
    );
  }
}

function defaultCommandRunner(cmd: string, args: string[] = [], execOptions: { timeout?: number; platform?: string } = {}): CommandRunResult {
  const isWin = (execOptions.platform || process.platform) === 'win32';
  const timeout = execOptions.timeout !== undefined ? execOptions.timeout : 3600000;
  const env = _labChildEnv();
  const res = (isWin && /\.cmd$/i.test(cmd))
    ? childProcess.spawnSync(`"${cmd}" ${args.join(' ')}`, { encoding: 'utf8', timeout, windowsHide: true, shell: true, env })
    : childProcess.spawnSync(cmd, args, { encoding: 'utf8', timeout, windowsHide: true, env });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function _probeBinary(runner: LabRunner, probeCmd: string, binary: string): string | null {
  try {
    const res = runner(probeCmd, [binary], { timeout: 3000 });
    if (res && res.status === 0 && res.stdout) return res.stdout.trim().split('\n')[0].trim();
  } catch (_) { /* probe failed */ }
  return null;
}

function checkEngineInstalled(engine?: string | null, options: LabOptions = {}): { installed: boolean; engine: string | null; path: string | null } {
  const runner = options.runner || defaultCommandRunner;
  const targetEngine = engine || getRequiredEngine(options.platform || process.platform);
  if (!targetEngine) return { installed: false, engine: null, path: null };

  const binaryToCheck = targetEngine === 'lxc' ? 'lxc' : 'docker';
  const probeCmd = (options.platform || process.platform) === 'win32' ? 'where' : 'which';
  const resolvedPath = _probeBinary(runner, probeCmd, binaryToCheck);
  if (resolvedPath) return { installed: true, engine: targetEngine, path: resolvedPath };

  if (targetEngine === 'lxc') {
    const altPath = _probeBinary(runner, probeCmd, 'lxc-info');
    if (altPath) return { installed: true, engine: 'lxc', path: altPath };
  }
  return { installed: false, engine: targetEngine, path: null };
}

function detectEngines(options: LabOptions = {}): {
  lxc: { installed: boolean; engine: string | null; path: string | null };
  docker: { installed: boolean; engine: string | null; path: string | null };
  available: Array<'lxc' | 'docker'>;
  preferred: 'lxc' | 'docker' | null;
} {
  const platform = options.platform || process.platform;
  const lxcCheck = (platform === 'linux')
    ? checkEngineInstalled('lxc', options)
    : { installed: false, engine: 'lxc', path: null };
  const dockerCheck = checkEngineInstalled('docker', options);

  const available: Array<'lxc' | 'docker'> = [];
  if (platform === 'linux') {
    if (lxcCheck.installed) available.push('lxc');
    if (dockerCheck.installed) available.push('docker');
  } else if (platform === 'win32' || platform === 'darwin') {
    if (dockerCheck.installed) available.push('docker');
  }

  return { lxc: lxcCheck, docker: dockerCheck, available, preferred: available.length > 0 ? available[0] : null };
}

function resolveEngine(options: LabOptions = {}): 'lxc' | 'docker' | null {
  if (options.engine && (options.engine === 'lxc' || options.engine === 'docker')) return options.engine;
  const detected = detectEngines(options);
  if (detected.preferred) return detected.preferred;
  return getRequiredEngine(options.platform || process.platform);
}

interface LxcContainerRaw {
  status?: string;
  state?: { network?: Record<string, { addresses?: Array<{ family?: string; address?: string }> }> };
  devices?: Record<string, { type?: string; network?: string; parent?: string }>;
  expanded_devices?: Record<string, { type?: string; network?: string; parent?: string }>;
}

function _parseLxcContainerInfo(container: LxcContainerRaw): { isRunning: boolean; containerIps: string[]; bridgeName: string | null } {
  const isRunning = Boolean(container.status && container.status.toUpperCase() === 'RUNNING');
  const containerIps: string[] = [];
  const net = (container.state && container.state.network) || {};

  for (const [ifName, ifData] of Object.entries(net)) {
    if (ifName === 'lo') continue;
    for (const addr of (ifData.addresses || [])) {
      if (addr.family === 'inet' && addr.address) containerIps.push(addr.address);
    }
  }

  let bridgeName: string | null = null;
  const devices = container.devices || container.expanded_devices || {};
  for (const dev of Object.values(devices)) {
    if (dev.type === 'nic') {
      bridgeName = dev.network || dev.parent || null;
      break;
    }
  }
  return { isRunning, containerIps, bridgeName };
}

function _resolveLxcBridgeFromConfig(runner: LabRunner, labName: string): string | null {
  const configRes = runner('lxc', ['config', 'show', labName], { timeout: 15000 });
  if (configRes && configRes.status === 0 && configRes.stdout) {
    const match = configRes.stdout.match(/(?:network|parent):\s*([a-zA-Z0-9_-]+)/);
    if (match) return match[1];
  }
  return null;
}

function _verifyLxcBridge(runner: LabRunner, bridgeName: string | null, containerIps: string[]): { networkIsolated: boolean; isolationDetails: string } {
  if (!bridgeName) {
    return { networkIsolated: false, isolationDetails: 'LXC container has no verifiable bridge device attached' };
  }
  const netRes = runner('lxc', ['network', 'show', bridgeName], { timeout: 15000 });
  if (netRes && netRes.status === 0 && netRes.stdout) {
    const natMatch = netRes.stdout.match(/ipv4\.nat:\s*"?([a-zA-Z0-9_-]+)"?/);
    const hasNat = (natMatch ? natMatch[1].toLowerCase() : 'true') === 'true';
    if (hasNat) {
      return {
        networkIsolated: false,
        isolationDetails: `LXC bridge "${bridgeName}" has NAT enabled (ipv4.nat: true). Outbound internet access is not isolated.`
      };
    }
    return {
      networkIsolated: true,
      isolationDetails: `LXC bridge "${bridgeName}" verified isolated (ipv4.nat: false, container IPs: ${containerIps.join(', ') || 'assigned'})`
    };
  }
  return { networkIsolated: false, isolationDetails: `LXC bridge "${bridgeName}" could not be verified via lxc network show` };
}

function _getLxcLabStatus(runner: LabRunner, labName: string): LabStatusResult {
  const listRes = runner('lxc', ['list', `^${labName}$`, '--format=json'], { timeout: 15000 });
  let isRunning = false;
  let bridgeName: string | null = null;
  let containerIps: string[] = [];

  if (listRes && listRes.status === 0 && listRes.stdout) {
    try {
      const parsed = JSON.parse(listRes.stdout) as LxcContainerRaw[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        const info = _parseLxcContainerInfo(parsed[0]);
        isRunning = info.isRunning;
        containerIps = info.containerIps;
        bridgeName = info.bridgeName;
      }
    } catch (_) { /* ignore */ }
  }

  if (!bridgeName) bridgeName = _resolveLxcBridgeFromConfig(runner, labName);
  if (!listRes || listRes.status !== 0 || !listRes.stdout?.trim() || listRes.stdout.trim() === '[]') {
    const infoRes = runner('lxc-info', ['-n', labName], { timeout: 8000 });
    if (!infoRes || infoRes.status !== 0) {
      return { exists: false, running: false, network_isolated: false, details: 'Container not found' };
    }
    isRunning = /state:\s*running/i.test(infoRes.stdout);
  }

  const { networkIsolated, isolationDetails } = _verifyLxcBridge(runner, bridgeName, containerIps);
  return { exists: true, running: isRunning, network_isolated: networkIsolated, bridge: bridgeName, ips: containerIps, details: isolationDetails };
}

function _inspectDockerNetworkList(runner: LabRunner, networkNames: string[]): { allInternal: boolean; checkedDetails: string[] } {
  let allInternal = true;
  const checkedDetails: string[] = [];
  for (const netName of networkNames) {
    const netInspect = runner('docker', ['network', 'inspect', netName, '--format={{.Internal}}|{{.Driver}}'], { timeout: 5000 });
    if (netInspect && netInspect.status === 0 && netInspect.stdout) {
      const [internalStr, driver] = netInspect.stdout.trim().split('|');
      const isInternal = internalStr === 'true';
      if (!isInternal) allInternal = false;
      checkedDetails.push(`${netName} (internal: ${isInternal ? 'true' : 'false'}, driver: ${driver || 'unknown'})`);
    } else {
      allInternal = false;
      checkedDetails.push(`${netName} (unverifiable network inspect)`);
    }
  }
  return { allInternal, checkedDetails };
}

function _getDockerLabStatus(runner: LabRunner, labName: string): LabStatusResult {
  const inspectRes = runner('docker', ['inspect', labName, '--format={{.State.Running}}|{{.HostConfig.NetworkMode}}|{{json .NetworkSettings.Networks}}'], { timeout: 5000 });
  if (!inspectRes || inspectRes.status !== 0 || !inspectRes.stdout) {
    return { exists: false, running: false, network_isolated: false, details: 'Docker container not found or inspect failed' };
  }
  const parts = inspectRes.stdout.trim().split('|');
  const isRunning = parts[0] === 'true';
  if ((parts[1] || '') === 'host') {
    return { exists: true, running: isRunning, network_isolated: false, details: 'Docker container uses host network stack (NetworkMode: host)' };
  }

  let networksObj: Record<string, unknown> = {};
  try { networksObj = JSON.parse(parts[2] || '{}') as Record<string, unknown>; } catch (_) { /* ignore */ }
  const networkNames = Object.keys(networksObj);
  if (networkNames.length === 0) {
    return { exists: true, running: isRunning, network_isolated: false, details: 'Docker container has no attached networks' };
  }
  if (networkNames.includes('bridge')) {
    return { exists: true, running: isRunning, network_isolated: false, details: 'Docker container attached to default "bridge" network with internet NAT masquerading. Isolated internal network required.' };
  }
  const { allInternal, checkedDetails } = _inspectDockerNetworkList(runner, networkNames);
  return {
    exists: true,
    running: isRunning,
    network_isolated: allInternal,
    details: allInternal ? `Docker networks verified internal: ${checkedDetails.join(', ')}` : `Docker networks not isolated: ${checkedDetails.join(', ')}`
  };
}

function getLabStatus(labName = DEFAULT_LAB_NAME, engine?: string | null, options: LabOptions = {}): LabStatusResult {
  const runner = options.runner || defaultCommandRunner;
  const targetEngine = engine || getRequiredEngine(options.platform || process.platform);
  if (!targetEngine) return { exists: false, running: false, network_isolated: false, details: 'Unknown engine' };
  try {
    if (targetEngine === 'lxc') return _getLxcLabStatus(runner, labName);
    if (targetEngine === 'docker') return _getDockerLabStatus(runner, labName);
  } catch (_) { /* fallback below */ }
  return { exists: false, running: false, network_isolated: false, details: 'Container not found or query failed' };
}

export interface ValidateLabParams {
  lab_name?: string;
  lab?: string;
  target?: string;
  scope?: string;
  host?: boolean;
  run_on_host?: boolean;
  direct_host?: boolean;
  allow_sandbox_redirect?: boolean;
  [key: string]: unknown;
}

export interface LabValidationReport {
  ready: boolean;
  declined: boolean;
  host_execution_denied: boolean;
  lab_name: string;
  engine: string | null;
  network_isolated: boolean;
  cleanup_confirmed: boolean;
  lab_running?: boolean;
  details?: string;
  reason?: string;
}

function validateLabPrerequisites(params: ValidateLabParams = {}, options: LabOptions = {}): LabValidationReport {
  const engine = options.platformEngine || options.engine || resolveEngine(options);
  const labName = (params.lab_name || params.lab || DEFAULT_LAB_NAME).trim();
  const target = (params.target || params.scope || '').trim().toLowerCase();
  const isHostTarget = target === 'host' || target === 'localhost' || target === '127.0.0.1' ||
    params.host === true || params.run_on_host === true || params.direct_host === true || labName === 'host';

  if (isHostTarget && !params.allow_sandbox_redirect) {
    return { ready: false, declined: false, host_execution_denied: true, lab_name: labName, engine, network_isolated: false, cleanup_confirmed: true, reason: HOST_EXECUTION_DENIED_REASON };
  }
  if (labName !== DEFAULT_LAB_NAME) {
    return { ready: false, declined: false, host_execution_denied: true, lab_name: labName, engine, network_isolated: false, cleanup_confirmed: true, reason: INVALID_LAB_NAME_REASON };
  }
  const engineCheck = checkEngineInstalled(engine, options);
  if (!engineCheck.installed) {
    return { ready: false, declined: true, host_execution_denied: true, lab_name: DEFAULT_LAB_NAME, engine, network_isolated: false, cleanup_confirmed: true, reason: DECLINE_NO_ENGINE };
  }

  const failureReport = (reason: string): LabValidationReport => ({
    ready: false, declined: false, host_execution_denied: true, lab_name: DEFAULT_LAB_NAME, engine, network_isolated: false, cleanup_confirmed: true, reason
  });

  let labStatus = options.mockLabStatus || getLabStatus(DEFAULT_LAB_NAME, engine, options);
  if (!labStatus.exists && !options.skip_container_precheck && options.auto_provision !== false) {
    const provRes = provisionLab(DEFAULT_LAB_NAME, engine, options);
    if (provRes && provRes.ok) labStatus = options.mockLabStatus || getLabStatus(DEFAULT_LAB_NAME, engine, options);
  }
  if (!labStatus.exists && !options.skip_container_precheck) {
    return failureReport(`Sandbox container "${DEFAULT_LAB_NAME}" does not exist in ${String(engine)}. Run "konoha akatsuki init" to prepare the environment.`);
  }
  if (labStatus.exists && !labStatus.network_isolated && options.auto_provision !== false) {
    provisionLab(DEFAULT_LAB_NAME, engine, options);
    labStatus = options.mockLabStatus || getLabStatus(DEFAULT_LAB_NAME, engine, options);
  }
  if (labStatus.exists && !labStatus.network_isolated) {
    return failureReport(`Container "${DEFAULT_LAB_NAME}" network isolation failed: container must not share the host network stack. Run "konoha akatsuki init" to reconfigure network.`);
  }

  return {
    ready: true, declined: false, host_execution_denied: true, lab_name: DEFAULT_LAB_NAME,
    engine, network_isolated: true, lab_running: labStatus.running, cleanup_confirmed: true, details: labStatus.details
  };
}

function executeInLab(labName = DEFAULT_LAB_NAME, command: string | string[], options: LabOptions = {}): CommandRunResult {
  if (options.mockExecResult) return options.mockExecResult;
  const runner = options.runner || defaultCommandRunner;
  const engine = options.engine || getRequiredEngine(options.platform || process.platform);
  const execOpts = { timeout: options.timeout !== undefined ? options.timeout : 3600000 };
  const cmdArgs = Array.isArray(command) ? command : ['sh', '-c', command];
  if (engine === 'lxc') return runner('lxc', ['exec', labName, '--', ...cmdArgs], execOpts);
  if (engine === 'docker') return runner('docker', ['exec', labName, ...cmdArgs], execOpts);
  return { status: 1, stdout: '', stderr: `Unsupported engine: ${String(engine)}` };
}

function _formatTeardownFailure(labName: string, targetEngine: string | null, cleanRes: CommandRunResult | null | undefined) {
  if (cleanRes && cleanRes.stderr && /not running/i.test(cleanRes.stderr)) {
    return { cleanup_confirmed: true, engine: targetEngine, message: `Cleanup verified: container "${labName}" is stopped (no active processes).` };
  }
  return {
    cleanup_confirmed: false,
    engine: targetEngine,
    message: `Teardown command in container "${labName}" failed with status ${cleanRes ? String(cleanRes.status) : 'null'}: ${cleanRes ? cleanRes.stderr : 'no output'}`
  };
}

function teardownLab(labName = DEFAULT_LAB_NAME, engine: string | null = null, options: LabOptions = {}): { cleanup_confirmed: boolean; engine?: string | null; message: string } {
  if (options.mockCleanupResult) return options.mockCleanupResult;
  const targetEngine = engine || getRequiredEngine(options.platform || process.platform);
  const runner = options.runner || defaultCommandRunner;
  try {
    const cleanupCmd = 'for pid in $(pgrep -f "nmap|tshark|tcpdump|msf|zap|nuclei|ffuf|sqlmap|testssl|trivy|probe|fuzz|exploit" 2>/dev/null); do [ "$pid" != "$$" ] && [ "$pid" != "$PPID" ] && kill "$pid" 2>/dev/null || true; done; rm -rf /tmp/akatsuki_* /tmp/recon_* 2>/dev/null || true';
    let cleanRes: CommandRunResult;
    if (targetEngine === 'lxc') {
      cleanRes = runner('lxc', ['exec', labName, '--', 'sh', '-c', cleanupCmd], { timeout: 8000 });
    } else if (targetEngine === 'docker') {
      cleanRes = runner('docker', ['exec', labName, 'sh', '-c', cleanupCmd], { timeout: 8000 });
    } else {
      return { cleanup_confirmed: false, engine: targetEngine, message: `Teardown failed: unsupported engine "${String(targetEngine)}".` };
    }
    if (!cleanRes || cleanRes.status !== 0) return _formatTeardownFailure(labName, targetEngine, cleanRes);
    try { labDb.purgeLabDb(); } catch (_) { /* best-effort */ }
    return { cleanup_confirmed: true, engine: targetEngine, message: `Cleanup verified in sandbox container "${labName}". Residual attack processes terminated and host filesystem untouched.` };
  } catch (err) {
    return { cleanup_confirmed: false, engine: targetEngine, message: `Teardown execution failed with exception: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function _runFallbackProvision(runner: LabRunner, labName: string, targetEngine: string | null): void {
  if (targetEngine === 'lxc') {
    runner('lxc', ['network', 'create', 'labbr0', 'ipv4.address=10.77.77.1/24', 'ipv4.nat=false', 'ipv6.address=none'], { timeout: 10000 });
    runner('lxc', ['init', 'images:debian/12', labName, '--network=labbr0'], { timeout: 30000 });
    runner('lxc', ['start', labName], { timeout: 15000 });
  } else if (targetEngine === 'docker') {
    runner('docker', ['network', 'create', '--internal', '--subnet=10.77.77.0/24', 'akatsuki-net'], { timeout: 10000 });
    runner('docker', ['run', '-d', '--name', labName, '--network', 'akatsuki-net', '--restart', 'unless-stopped', 'debian:12-slim', 'tail', '-f', '/dev/null'], { timeout: 30000 });
  }
}

function provisionLab(labName = DEFAULT_LAB_NAME, engine: string | null = null, options: LabOptions = {}): {
  ok: boolean; status?: string; error?: string; lab_name: string; engine: string | null; network_isolated?: boolean; details?: string;
} {
  if (options.mockProvisionResult) return { lab_name: labName, engine, ...options.mockProvisionResult };
  if (process.env.KONOHA_MOCK_PROVISION === '1') return { ok: true, status: 'running', lab_name: labName, engine: engine || 'docker', network_isolated: true };

  const targetEngine = engine || getRequiredEngine(options.platform || process.platform);
  const runner = options.runner || defaultCommandRunner;
  const engineCheck = checkEngineInstalled(targetEngine, options);
  if (!engineCheck.installed) return { ok: false, error: DECLINE_NO_ENGINE, lab_name: labName, engine: targetEngine };

  const currentStatus = getLabStatus(labName, targetEngine, options);
  if (currentStatus.running && currentStatus.network_isolated) {
    return { ok: true, status: 'already_running', lab_name: labName, engine: targetEngine, network_isolated: true };
  }

  const templateScript = resolveAkatsukiTemplate(targetEngine === 'lxc' ? 'lxc' : 'docker', 'setup.sh');
  try {
    if (fs.existsSync(templateScript)) {
      const res = runner('bash', [templateScript], { timeout: options.timeout !== undefined ? options.timeout : 3600000 });
      if (!res || res.status !== 0) return { ok: false, error: (res && res.stderr) || 'Lab setup script failed', lab_name: labName, engine: targetEngine };
    } else {
      _runFallbackProvision(runner, labName, targetEngine);
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), lab_name: labName, engine: targetEngine };
  }

  const postStatus = getLabStatus(labName, targetEngine, options);
  return {
    ok: Boolean(postStatus.running || postStatus.exists),
    status: postStatus.running ? 'running' : 'created',
    lab_name: labName,
    engine: targetEngine,
    network_isolated: postStatus.network_isolated,
    details: postStatus.details
  };
}

function stopLab(labName = DEFAULT_LAB_NAME, engine: string | null = null, options: LabOptions = {}): { ok: boolean; status: string; lab_name: string; engine: string | null } {
  if (options.mockStopResult) return options.mockStopResult;
  if (process.env.KONOHA_MOCK_PROVISION === '1') return { ok: true, status: 'stopped', lab_name: labName, engine: engine || 'docker' };
  const targetEngine = engine || getRequiredEngine(options.platform || process.platform);
  const runner = options.runner || defaultCommandRunner;
  teardownLab(labName, targetEngine, options);
  try {
    if (targetEngine === 'lxc') runner('lxc', ['stop', labName, '--force'], { timeout: 10000 });
    else if (targetEngine === 'docker') runner('docker', ['stop', labName], { timeout: 10000 });
  } catch (_) { /* best-effort container stop */ }
  return { ok: true, status: 'stopped', lab_name: labName, engine: targetEngine };
}

const { purgeLabDb } = labDb;

export {
  DEFAULT_LAB_NAME,
  DECLINE_NO_ENGINE,
  HOST_EXECUTION_DENIED_REASON,
  INVALID_LAB_NAME_REASON,
  getRequiredEngine,
  detectEngines,
  resolveEngine,
  checkEngineInstalled,
  getLabStatus,
  validateLabPrerequisites,
  executeInLab,
  teardownLab,
  purgeLabDb,
  _seedLabKaliTools,
  _labChildEnv,
  provisionLab,
  stopLab
};
