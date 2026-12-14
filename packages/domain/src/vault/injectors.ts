/**
 * Cross-OS Ephemeral Credential Injectors for the Konoha Credentials Vault broker.
 *
 * Security invariants:
 *   - Every child process runs with `shell: false` and explicit `args[]`.
 *   - Every child process receives a strict allowlist-only environment via `buildVaultChildEnv`.
 *   - Secrets are NEVER passed in argv.
 *   - Temporary files live in a private `0700` dir, are written `0600`, and are
 *     overwritten with zero bytes BEFORE unlink in `finally` (and on `process.on('exit')`).
 */

'use strict';

import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  VaultAkSkPayload,
  VaultApiKeyPayload,
  VaultCredentialMeta,
  VaultGenericSecretPayload,
  VaultKubeconfigPayload,
  VaultRunRequest,
  VaultSecretPayload,
  VaultSshKeyPayload,
  VaultTokenPayload,
  VaultUsernamePasswordPayload
} from '@konoha/contracts';
import { swallow } from '@konoha/kernel';
import { buildVaultChildEnv, sanitizeUserEnvOverrides } from './env.js';
import { executeHttpVaultRequest } from './http_injector.js';
import type { InjectorExecResult, VaultFetchImpl } from './http_injector.js';
import { extractCurlUrlEntries } from './policy.js';
import { validateHttpTargetUrl } from './ssrf.js';
import type { DnsLookupFn } from './ssrf.js';
import { injectSshKey, injectSshPassword } from './injectors_ssh.js';

export interface VaultSpawnSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
  stdin?: string;
  timeoutMs: number;
  shell: false;
}

export type VaultSpawnRunner = (spec: VaultSpawnSpec) => Promise<InjectorExecResult>;

export interface EphemeralWorkspace {
  readonly dir: string;
  writePrivateFile(filename: string, content: string, mode?: number): string;
  trackPid(pid: number): void;
  cleanup(): void;
}

export interface VaultInjectorOptions {
  timeoutMs: number;
  baseEnv?: NodeJS.ProcessEnv;
  spawnRunner?: VaultSpawnRunner;
  fetchImpl?: VaultFetchImpl;
  dnsLookup?: DnsLookupFn;
  platform?: NodeJS.Platform;
  injectMode?: 'env' | 'stdin';
}

const MAX_CHILD_OUTPUT_BYTES = 1024 * 1024;
const ACTIVE_WORKSPACES = new Set<EphemeralWorkspace>();
let exitHookRegistered = false;
let signalHooksRegistered = false;

function cleanupAllActiveWorkspaces(): void {
  for (const ws of Array.from(ACTIVE_WORKSPACES)) {
    ws.cleanup();
  }
}

function unregisterSignalHooks(): void {
  if (!signalHooksRegistered) return;
  signalHooksRegistered = false;
  process.removeListener('SIGINT', onSigIntCleanup);
  process.removeListener('SIGTERM', onSigTermCleanup);
}

function onSigIntCleanup(): void {
  cleanupAllActiveWorkspaces();
  unregisterSignalHooks();
  process.kill(process.pid, 'SIGINT');
}

function onSigTermCleanup(): void {
  cleanupAllActiveWorkspaces();
  unregisterSignalHooks();
  process.kill(process.pid, 'SIGTERM');
}

function registerSignalCleanupHooks(): void {
  if (signalHooksRegistered || ACTIVE_WORKSPACES.size === 0) return;
  signalHooksRegistered = true;
  process.once('SIGINT', onSigIntCleanup);
  process.once('SIGTERM', onSigTermCleanup);
}

function registerExitCleanupHook(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.on('exit', cleanupAllActiveWorkspaces);
}

function overwriteFdWithZeros(fd: number, size: number): void {
  const zeros = Buffer.alloc(Math.min(size, 65536), 0);
  let offset = 0;
  while (offset < size) {
    const chunk = Math.min(zeros.length, size - offset);
    fs.writeSync(fd, zeros, 0, chunk, offset);
    offset += chunk;
  }
  fs.fsyncSync(fd);
}

function zeroAndUnlinkFile(filePath: string): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const stat = fs.lstatSync(filePath);
    if (!stat.isSymbolicLink() && stat.isFile() && stat.size > 0) {
      const fd = fs.openSync(filePath, 'r+');
      try {
        overwriteFdWithZeros(fd, stat.size);
      } finally {
        fs.closeSync(fd);
      }
    }
    fs.unlinkSync(filePath);
  } catch (err) {
    swallow(err, 'vault_injectors:zero_and_unlink');
  }
}

function killTrackedPid(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch (err) {
    swallow(err, 'vault_injectors:kill_pid');
  }
}

function restrictWindowsFileAcl(filePath: string): void {
  try {
    const user = os.userInfo().username;
    if (!user) return;
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const icaclsBin = path.join(sysRoot, 'System32', 'icacls.exe');
    spawnSync(icaclsBin, [filePath, '/inheritance:r', '/grant:r', `${user}:(R,W)`], {
      shell: false,
      stdio: 'ignore'
    });
  } catch (err) {
    swallow(err, 'vault_injectors:win_icacls');
  }
}

/** Create a private `0700` ephemeral workspace with guaranteed zero-overwrite cleanup. */
export function createEphemeralWorkspace(platform: NodeJS.Platform = process.platform): EphemeralWorkspace {
  registerExitCleanupHook();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-vault-'));
  if (platform !== 'win32') {
    fs.chmodSync(dir, 0o700);
  }
  const trackedFiles: string[] = [];
  const trackedPids = new Set<number>();
  let cleaned = false;

  const ws: EphemeralWorkspace = {
    dir,
    writePrivateFile(filename: string, content: string, mode = 0o600): string {
      if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
        throw new Error(`Invalid ephemeral vault filename: ${filename}`);
      }
      const target = path.join(dir, filename);
      fs.writeFileSync(target, content, { encoding: 'utf8', mode });
      if (platform !== 'win32') {
        fs.chmodSync(target, mode);
      } else {
        restrictWindowsFileAcl(target);
      }
      trackedFiles.push(target);
      return target;
    },
    trackPid(pid: number): void {
      if (Number.isInteger(pid) && pid > 0) trackedPids.add(pid);
    },
    cleanup(): void {
      if (cleaned) return;
      cleaned = true;
      for (const pid of trackedPids) {
        killTrackedPid(pid);
      }
      trackedPids.clear();
      for (const filePath of trackedFiles) {
        zeroAndUnlinkFile(filePath);
      }
      trackedFiles.length = 0;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (err) {
        swallow(err, 'vault_injectors:rm_dir');
      }
      ACTIVE_WORKSPACES.delete(ws);
      if (ACTIVE_WORKSPACES.size === 0) {
        unregisterSignalHooks();
      }
    }
  };

  ACTIVE_WORKSPACES.add(ws);
  registerSignalCleanupHooks();
  return ws;
}

/**
 * Resolve a bare binary name to an absolute path from trusted host PATH
 * (skipping relative entries like `.` and never searching `cwd`).
 */
export function resolveTrustedBinary(
  command: string,
  trustedEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string {
  const trimmed = (command || '').trim();
  if (!trimmed || path.isAbsolute(trimmed) || trimmed.includes('/') || trimmed.includes('\\')) {
    return trimmed;
  }
  const rawPath = trustedEnv.PATH ?? trustedEnv.Path ?? process.env.PATH ?? '';
  if (!rawPath) return trimmed;
  const delim = platform === 'win32' ? ';' : ':';
  const dirs = rawPath.split(delim).map((d) => d.trim()).filter((d) => d && d !== '.' && path.isAbsolute(d));
  const pathExt = platform === 'win32'
    ? (trustedEnv.PATHEXT || process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
        .split(';')
        .map((e) => e.trim())
        .filter(Boolean)
    : [''];
  const candidates = platform === 'win32'
    ? (path.extname(trimmed) ? [trimmed] : ['', ...pathExt].map((ext) => `${trimmed}${ext}`))
    : [trimmed];

  for (const dir of dirs) {
    for (const name of candidates) {
      const fullPath = path.join(dir, name);
      try {
        const st = fs.statSync(fullPath);
        if (!st.isFile()) continue;
        if (platform !== 'win32') {
          fs.accessSync(fullPath, fs.constants.X_OK);
        }
        return fullPath;
      } catch (err) {
        swallow(err, 'vault_injectors#resolveTrustedBinaryPath');
      }
    }
  }
  return trimmed;
}

/** Default safe child process runner enforcing `shell: false`, trusted binary resolution, output caps, and timeout kill. */
export function defaultVaultSpawnRunner(spec: VaultSpawnSpec): Promise<InjectorExecResult> {
  return new Promise((resolve, reject) => {
    const trustedPathEnv: NodeJS.ProcessEnv = spec.env.PATH || spec.env.Path ? spec.env : process.env;
    const resolvedCommand = resolveTrustedBinary(spec.command, trustedPathEnv);
    const child = spawn(resolvedCommand, spec.args, {
      env: spec.env,
      cwd: spec.cwd,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 1500).unref();
    }, Math.max(100, spec.timeoutMs));
    timer.unref();

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= MAX_CHILD_OUTPUT_BYTES) return;
      const slice = chunk.subarray(0, MAX_CHILD_OUTPUT_BYTES - stdoutBytes);
      stdoutChunks.push(slice);
      stdoutBytes += slice.length;
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= MAX_CHILD_OUTPUT_BYTES) return;
      const slice = chunk.subarray(0, MAX_CHILD_OUTPUT_BYTES - stderrBytes);
      stderrChunks.push(slice);
      stderrBytes += slice.length;
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderrBase = Buffer.concat(stderrChunks).toString('utf8');
      const stderr = timedOut
        ? `${stderrBase}${stderrBase ? '\n' : ''}Process timed out after ${spec.timeoutMs}ms.`
        : stderrBase;
      resolve({ exitCode: timedOut ? 124 : (code ?? 1), stdout, stderr });
    });

    if (spec.stdin !== undefined && child.stdin) {
      child.stdin.write(spec.stdin);
    }
    child.stdin?.end();
  });
}

function escapeCurlConfigValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, '');
}

function runBrokeredTool(
  runner: VaultSpawnRunner,
  command: string,
  args: string[],
  brokerExtra: Record<string, string>,
  request: VaultRunRequest,
  options: VaultInjectorOptions,
  safeOverrides: Record<string, string>,
  stdinOverride?: string
): Promise<InjectorExecResult> {
  return runner({
    command,
    args,
    env: buildVaultChildEnv(brokerExtra, options.baseEnv, safeOverrides),
    cwd: request.cwd,
    stdin: stdinOverride !== undefined ? stdinOverride : request.stdin,
    timeoutMs: options.timeoutMs,
    shell: false
  });
}

async function buildHardenedCurlArgs(
  meta: VaultCredentialMeta,
  baseArgs: readonly string[],
  targetHost: string | undefined,
  dnsLookup: DnsLookupFn | undefined
): Promise<string[]> {
  const urlEntries = extractCurlUrlEntries(baseArgs);
  if (urlEntries.length > 1) {
    throw new Error('VAULT_DANGEROUS_ARG_BLOCKED: Multiple URLs in a single curl invocation are forbidden.');
  }
  const normalizedBase = [...baseArgs];
  let targetUrlStr = '';
  if (urlEntries.length === 1) {
    const entry = urlEntries[0];
    targetUrlStr = entry.normalized;
    if (entry.raw !== entry.normalized) {
      normalizedBase[entry.argIndex] = entry.kind === 'flag_eq'
        ? `--url=${entry.normalized}`
        : entry.normalized;
    }
  } else if (targetHost && targetHost.trim()) {
    const rawTarget = targetHost.trim();
    targetUrlStr = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawTarget) ? rawTarget : `https://${rawTarget}`;
  }
  if (!targetUrlStr) {
    throw new Error('VAULT_TARGET_HOST_REQUIRED: curl requires a validated target URL.');
  }
  const validated = await validateHttpTargetUrl(targetUrlStr, meta.allowedHosts, dnsLookup);
  if (!validated.ok) {
    throw new Error(`${validated.code}: ${validated.reason}`);
  }
  const port = validated.url.port || (validated.url.protocol === 'https:' ? '443' : '80');
  const rawIp = (validated.resolvedAddresses[0] || '').replace(/^\[|\]$/g, '');
  if (!rawIp) {
    throw new Error('VAULT_DNS_RESOLUTION_FAILED: Missing resolved IP address for curl --resolve.');
  }
  const pinnedIp = net.isIPv6(rawIp) ? `[${rawIp}]` : rawIp;
  const resolveHost = validated.url.hostname.replace(/\.+$/, '');
  return [
    '-q',
    '-K',
    '-',
    '--globoff',
    '--proto',
    '=http,https',
    '--max-redirs',
    '0',
    '--resolve',
    `${resolveHost}:${port}:${pinnedIp}`,
    ...normalizedBase
  ];
}

const SSH_DEPS = {
  resolveBinary: resolveTrustedBinary,
  runTool: runBrokeredTool
};

async function injectUsernamePassword(
  meta: VaultCredentialMeta,
  payload: VaultUsernamePasswordPayload,
  request: VaultRunRequest,
  ws: EphemeralWorkspace,
  runner: VaultSpawnRunner,
  options: VaultInjectorOptions
): Promise<InjectorExecResult> {
  const tool = request.tool.trim().toLowerCase();
  const baseArgs = Array.isArray(request.args) ? request.args.map(String) : [];
  const safeOverrides = sanitizeUserEnvOverrides(request.envOverrides);

  if (tool === 'http') {
    return executeHttpVaultRequest(meta, payload, request, options);
  }
  if (tool === 'curl') {
    const cfgStdin = `user = "${escapeCurlConfigValue(`${payload.username}:${payload.password}`)}"\n`;
    const curlArgs = await buildHardenedCurlArgs(meta, baseArgs, request.targetHost, options.dnsLookup);
    return runBrokeredTool(runner, 'curl', curlArgs, {}, request, options, safeOverrides, cfgStdin);
  }
  if (tool === 'ssh' || tool === 'scp' || tool === 'sftp' || tool === 'rsync') {
    return injectSshPassword(payload, { ws, runner, request, options, safeOverrides, deps: SSH_DEPS });
  }
  if (tool === 'psql') {
    const dbExtra: Record<string, string> = {
      PGPASSWORD: payload.password,
      ...(payload.username ? { PGUSER: payload.username } : {})
    };
    return runBrokeredTool(runner, 'psql', ['-X', ...baseArgs], dbExtra, request, options, safeOverrides);
  }
  if (tool === 'mysql') {
    return runBrokeredTool(runner, 'mysql', ['--no-defaults', ...baseArgs], { MYSQL_PWD: payload.password }, request, options, safeOverrides);
  }
  throw new Error(`VAULT_UNSUPPORTED_TOOL: Tool "${tool}" is not supported for username_password credentials.`);
}

async function injectKubeconfig(
  payload: VaultKubeconfigPayload,
  request: VaultRunRequest,
  ws: EphemeralWorkspace,
  runner: VaultSpawnRunner,
  options: VaultInjectorOptions
): Promise<InjectorExecResult> {
  const tool = request.tool.trim().toLowerCase();
  const kubePath = ws.writePrivateFile('kubeconfig.yaml', payload.kubeconfigYaml, 0o600);
  const safeOverrides = sanitizeUserEnvOverrides(request.envOverrides);
  const args = Array.isArray(request.args) ? request.args.map(String) : [];
  return runBrokeredTool(runner, tool, args, { KUBECONFIG: kubePath }, request, options, safeOverrides);
}

async function injectAkSk(
  meta: VaultCredentialMeta,
  payload: VaultAkSkPayload,
  request: VaultRunRequest,
  runner: VaultSpawnRunner,
  options: VaultInjectorOptions
): Promise<InjectorExecResult> {
  const tool = request.tool.trim().toLowerCase();
  const baseArgs = Array.isArray(request.args) ? request.args.map(String) : [];
  const safeOverrides = sanitizeUserEnvOverrides(request.envOverrides);

  for (let i = 0; i < baseArgs.length; i += 1) {
    const raw = baseArgs[i].trim();
    const lower = raw.toLowerCase();
    if (lower === '--endpoint-url' || lower.startsWith('--endpoint-url=')) {
      const endpointVal = lower.startsWith('--endpoint-url=')
        ? raw.slice('--endpoint-url='.length).trim()
        : (baseArgs[i + 1] || '').trim();
      const validated = await validateHttpTargetUrl(endpointVal, meta.allowedHosts, options.dnsLookup);
      if (!validated.ok) {
        throw new Error(`${validated.code}: ${validated.reason}`);
      }
      if (lower === '--endpoint-url') i += 1;
    }
  }

  const awsExtra: Record<string, string> = {
    AWS_ACCESS_KEY_ID: payload.accessKeyId,
    AWS_SECRET_ACCESS_KEY: payload.secretAccessKey
  };
  if (payload.sessionToken) awsExtra.AWS_SESSION_TOKEN = payload.sessionToken;
  if (payload.region) {
    awsExtra.AWS_DEFAULT_REGION = payload.region;
    awsExtra.AWS_REGION = payload.region;
  }
  const command = tool === 's3' ? 'aws' : tool;
  const args = tool === 's3' ? ['s3', ...baseArgs] : baseArgs;
  return runBrokeredTool(runner, command, args, awsExtra, request, options, safeOverrides);
}

async function injectTokenOrApiKey(
  meta: VaultCredentialMeta,
  payload: VaultTokenPayload | VaultApiKeyPayload,
  request: VaultRunRequest,
  runner: VaultSpawnRunner,
  options: VaultInjectorOptions
): Promise<InjectorExecResult> {
  const tool = request.tool.trim().toLowerCase();
  const baseArgs = Array.isArray(request.args) ? request.args.map(String) : [];
  const safeOverrides = sanitizeUserEnvOverrides(request.envOverrides);

  if (tool === 'http') {
    return executeHttpVaultRequest(meta, payload, request, options);
  }
  if (tool === 'curl') {
    const headerLine = meta.kind === 'token'
      ? `Authorization: Bearer ${(payload as VaultTokenPayload).token}`
      : (() => {
          const ak = payload as VaultApiKeyPayload;
          const hName = (ak.headerName || 'Authorization').trim() || 'Authorization';
          const prefix = ak.prefix !== undefined ? ak.prefix.trim() : (hName.toLowerCase() === 'authorization' ? 'Bearer' : '');
          return `${hName}: ${prefix ? `${prefix} ${ak.apiKey}` : ak.apiKey}`;
        })();
    const curlArgs = await buildHardenedCurlArgs(meta, baseArgs, request.targetHost, options.dnsLookup);
    const cfgStdin = `header = "${escapeCurlConfigValue(headerLine)}"\n`;
    return runBrokeredTool(runner, 'curl', curlArgs, {}, request, options, safeOverrides, cfgStdin);
  }
  if (tool === 'gh') {
    for (let i = 0; i < baseArgs.length; i += 1) {
      const tok = baseArgs[i].trim();
      const lower = tok.toLowerCase();
      if (lower === '--hostname' || lower.startsWith('--hostname=')) {
        const rawHost = lower.startsWith('--hostname=') ? tok.slice('--hostname='.length).trim() : (baseArgs[i + 1] || '').trim();
        const urlStr = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawHost) ? rawHost : `https://${rawHost}`;
        const validated = await validateHttpTargetUrl(urlStr, meta.allowedHosts, options.dnsLookup);
        if (!validated.ok) {
          throw new Error(`${validated.code}: ${validated.reason}`);
        }
        if (lower === '--hostname') i += 1;
      } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(tok)) {
        const validated = await validateHttpTargetUrl(tok, meta.allowedHosts, options.dnsLookup);
        if (!validated.ok) {
          throw new Error(`${validated.code}: ${validated.reason}`);
        }
      }
    }
  }
  const tokenVal = meta.kind === 'token'
    ? (payload as VaultTokenPayload).token
    : (payload as VaultApiKeyPayload).apiKey;
  return runBrokeredTool(runner, tool, baseArgs, { GH_TOKEN: tokenVal }, request, options, safeOverrides);
}

async function injectGenericSecret(
  payload: VaultGenericSecretPayload,
  request: VaultRunRequest,
  runner: VaultSpawnRunner,
  options: VaultInjectorOptions
): Promise<InjectorExecResult> {
  const tool = request.tool.trim().toLowerCase();
  const baseArgs = Array.isArray(request.args) ? request.args.map(String) : [];
  const safeOverrides = sanitizeUserEnvOverrides(request.envOverrides);
  const useStdin = options.injectMode === 'stdin';
  const envVarName = (payload.envVarName || 'VAULT_SECRET').trim() || 'VAULT_SECRET';
  if (!useStdin && !Object.prototype.hasOwnProperty.call(sanitizeUserEnvOverrides({ [envVarName]: '1' }), envVarName)) {
    throw new Error(`VAULT_INVALID_ENV_VAR: Target environment variable "${envVarName}" is forbidden.`);
  }

  const command = tool === 'custom' ? (baseArgs[0] || '') : tool;
  if (!command) {
    throw new Error('VAULT_CUSTOM_COMMAND_REQUIRED: custom tool requires an executable name in args[0].');
  }
  const args = tool === 'custom' ? baseArgs.slice(1) : baseArgs;
  const brokerExtra = useStdin ? {} : { [envVarName]: payload.value };
  return runBrokeredTool(
    runner,
    command,
    args,
    brokerExtra,
    request,
    options,
    safeOverrides,
    useStdin ? payload.value : request.stdin
  );
}

/**
 * Dispatch decrypted payload to its kind-specific ephemeral injector inside a
 * guaranteed-cleanup workspace boundary.
 */
export async function executeVaultInjection(
  meta: VaultCredentialMeta,
  payload: VaultSecretPayload,
  request: VaultRunRequest,
  options: VaultInjectorOptions
): Promise<InjectorExecResult> {
  const ws = createEphemeralWorkspace(options.platform);
  const runner = options.spawnRunner ?? defaultVaultSpawnRunner;
  try {
    if (meta.kind === 'ssh_key') {
      const safeOverrides = sanitizeUserEnvOverrides(request.envOverrides);
      return await injectSshKey(payload as VaultSshKeyPayload, { ws, runner, request, options, safeOverrides, deps: SSH_DEPS });
    }
    if (meta.kind === 'username_password') {
      return await injectUsernamePassword(meta, payload as VaultUsernamePasswordPayload, request, ws, runner, options);
    }
    if (meta.kind === 'kubeconfig') {
      return await injectKubeconfig(payload as VaultKubeconfigPayload, request, ws, runner, options);
    }
    if (meta.kind === 'ak_sk') {
      return await injectAkSk(meta, payload as VaultAkSkPayload, request, runner, options);
    }
    if (meta.kind === 'token' || meta.kind === 'api_key') {
      return await injectTokenOrApiKey(meta, payload as VaultTokenPayload | VaultApiKeyPayload, request, runner, options);
    }
    return await injectGenericSecret(payload as VaultGenericSecretPayload, request, runner, options);
  } finally {
    ws.cleanup();
  }
}
