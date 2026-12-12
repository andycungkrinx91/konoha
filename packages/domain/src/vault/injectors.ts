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
import type { DnsLookupFn } from './ssrf.js';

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

function registerExitCleanupHook(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.on('exit', () => {
    for (const ws of Array.from(ACTIVE_WORKSPACES)) {
      ws.cleanup();
    }
  });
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
    }
  };

  ACTIVE_WORKSPACES.add(ws);
  return ws;
}

/** Default safe child process runner enforcing `shell: false`, output caps, and timeout kill. */
export function defaultVaultSpawnRunner(spec: VaultSpawnSpec): Promise<InjectorExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, {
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

function buildAskpassScript(
  ws: EphemeralWorkspace,
  envVarName: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (!/^[A-Z0-9_]+$/.test(envVarName)) {
    throw new Error(`Invalid askpass environment variable name: ${envVarName}`);
  }
  if (platform === 'win32') {
    const script = `@echo off\r\necho %${envVarName}%\r\n`;
    return ws.writePrivateFile('askpass.cmd', script, 0o700);
  }
  const script = `#!/bin/sh\nprintf '%s\\n' "$${envVarName}"\n`;
  return ws.writePrivateFile('askpass.sh', script, 0o700);
}

function buildSshCommonFlags(
  payload: VaultSshKeyPayload,
  ws: EphemeralWorkspace,
  baseArgs: readonly string[],
  tool: string,
  targetHost?: string,
  identityPath?: string
): { flags: string[]; finalArgs: string[] } {
  const flags = identityPath
    ? ['-i', identityPath, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes']
    : ['-o', 'IdentityFile=none', '-o', 'BatchMode=yes'];
  if (payload.knownHostsEntry && payload.knownHostsEntry.trim()) {
    const kh = payload.knownHostsEntry.endsWith('\n') ? payload.knownHostsEntry : `${payload.knownHostsEntry}\n`;
    const khPath = ws.writePrivateFile('known_hosts', kh, 0o600);
    flags.push('-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${khPath}`);
  }
  if (tool === 'ssh' && payload.defaultPort && !baseArgs.includes('-p')) {
    flags.push('-p', String(payload.defaultPort));
  }
  let finalArgs = [...baseArgs];
  const target = (targetHost || '').trim();
  if (tool === 'ssh' && target) {
    const hostLower = target.toLowerCase();
    const alreadyHasHost = finalArgs.some((a) => {
      const low = a.toLowerCase();
      return low === hostLower || low.endsWith(`@${hostLower}`);
    });
    if (!alreadyHasHost) {
      const dest = target.includes('@') || !payload.username ? target : `${payload.username}@${target}`;
      finalArgs = [dest, ...finalArgs];
    }
  }
  return { flags, finalArgs };
}

async function injectSshKey(
  payload: VaultSshKeyPayload,
  request: VaultRunRequest,
  ws: EphemeralWorkspace,
  runner: VaultSpawnRunner,
  options: VaultInjectorOptions
): Promise<InjectorExecResult> {
  const platform = options.platform ?? process.platform;
  const tool = request.tool.trim().toLowerCase();
  const baseArgs = Array.isArray(request.args) ? request.args.map(String) : [];
  const safeOverrides = sanitizeUserEnvOverrides(request.envOverrides);
  const keyPem = `${payload.privateKeyPem.replace(/\r\n/g, '\n').trimEnd()}\n`;

  if (platform === 'win32') {
    const keyPath = ws.writePrivateFile('id_vault', keyPem, 0o600);
    const { flags: sshFlags, finalArgs } = buildSshCommonFlags(payload, ws, baseArgs, tool, request.targetHost, keyPath);
    const isRsync = tool === 'rsync';
    const args = isRsync ? baseArgs : [...sshFlags, ...finalArgs];
    const extraEnv: Record<string, string> = isRsync
      ? { ...safeOverrides, RSYNC_RSH: `ssh ${sshFlags.join(' ')}` }
      : { ...safeOverrides };
    return runner({
      command: tool,
      args,
      env: buildVaultChildEnv(extraEnv, options.baseEnv),
      cwd: request.cwd,
      stdin: request.stdin,
      timeoutMs: options.timeoutMs,
      shell: false
    });
  }

  const sockPath = path.join(ws.dir, 'agent.sock');
  const agentEnv = buildVaultChildEnv({}, options.baseEnv);
  const agentRes = await runner({
    command: 'ssh-agent',
    args: ['-s', '-a', sockPath],
    env: agentEnv,
    timeoutMs: Math.min(options.timeoutMs, 10_000),
    shell: false
  });
  if (agentRes.exitCode !== 0) {
    throw new Error(`VAULT_SSH_AGENT_FAILED: Unable to start ephemeral ssh-agent: ${agentRes.stderr}`);
  }
  const pidMatch = /SSH_AGENT_PID=(\d+)/.exec(agentRes.stdout);
  if (pidMatch) {
    ws.trackPid(Number(pidMatch[1]));
  }

  const addExtra: Record<string, string> = { SSH_AUTH_SOCK: sockPath };
  if (payload.passphrase) {
    const askpass = buildAskpassScript(ws, 'KONOHA_VAULT_SSH_PASSPHRASE');
    addExtra.SSH_ASKPASS = askpass;
    addExtra.SSH_ASKPASS_REQUIRE = 'force';
    addExtra.DISPLAY = ':0';
    addExtra.KONOHA_VAULT_SSH_PASSPHRASE = payload.passphrase;
  }
  const addRes = await runner({
    command: 'ssh-add',
    args: ['-'],
    env: buildVaultChildEnv(addExtra, options.baseEnv),
    stdin: keyPem,
    timeoutMs: Math.min(options.timeoutMs, 10_000),
    shell: false
  });
  if (addRes.exitCode !== 0) {
    throw new Error(`VAULT_SSH_ADD_FAILED: Failed loading key into ephemeral ssh-agent: ${addRes.stderr}`);
  }

  // Export ONLY the non-secret public key from ephemeral ssh-agent so `-o IdentitiesOnly=yes` matches it strictly.
  let pubKeyPath: string | undefined;
  const listRes = await runner({
    command: 'ssh-add',
    args: ['-L'],
    env: buildVaultChildEnv({ SSH_AUTH_SOCK: sockPath }, options.baseEnv),
    timeoutMs: Math.min(options.timeoutMs, 10_000),
    shell: false
  });
  const pubLine = listRes.exitCode === 0
    ? listRes.stdout.split(/\r?\n/).find((l) => /^(?:ssh-|ecdsa-|sk-|rsa-sha2-)/.test(l.trim()))
    : undefined;
  if (pubLine) {
    pubKeyPath = ws.writePrivateFile('agent.pub', `${pubLine.trim()}\n`, 0o600);
  }

  const { flags: commonFlags, finalArgs } = buildSshCommonFlags(payload, ws, baseArgs, tool, request.targetHost, pubKeyPath);
  const isRsync = tool === 'rsync';
  const args = isRsync ? baseArgs : [...commonFlags, ...finalArgs];
  const runExtra: Record<string, string> = {
    ...safeOverrides,
    SSH_AUTH_SOCK: sockPath,
    ...(isRsync ? { RSYNC_RSH: `ssh ${commonFlags.join(' ')}` } : {})
  };
  return runner({
    command: tool,
    args,
    env: buildVaultChildEnv(runExtra, options.baseEnv),
    cwd: request.cwd,
    stdin: request.stdin,
    timeoutMs: options.timeoutMs,
    shell: false
  });
}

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
    return runner({
      command: 'curl',
      args: ['-K', '-', ...baseArgs],
      env: buildVaultChildEnv(safeOverrides, options.baseEnv),
      cwd: request.cwd,
      stdin: cfgStdin,
      timeoutMs: options.timeoutMs,
      shell: false
    });
  }
  if (tool === 'ssh') {
    const askpass = buildAskpassScript(ws, 'KONOHA_VAULT_SSH_PASSWORD', options.platform ?? process.platform);
    const env = buildVaultChildEnv({
      ...safeOverrides,
      SSH_ASKPASS: askpass,
      SSH_ASKPASS_REQUIRE: 'force',
      DISPLAY: ':0',
      KONOHA_VAULT_SSH_PASSWORD: payload.password
    }, options.baseEnv);
    return runner({
      command: 'ssh',
      args: ['-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=password,keyboard-interactive', ...baseArgs],
      env,
      cwd: request.cwd,
      stdin: request.stdin,
      timeoutMs: options.timeoutMs,
      shell: false
    });
  }
  const dbExtra: Record<string, string> = tool === 'psql'
    ? { ...safeOverrides, PGPASSWORD: payload.password, ...(payload.username ? { PGUSER: payload.username } : {}) }
    : { ...safeOverrides, MYSQL_PWD: payload.password };
  return runner({
    command: tool,
    args: baseArgs,
    env: buildVaultChildEnv(dbExtra, options.baseEnv),
    cwd: request.cwd,
    stdin: request.stdin,
    timeoutMs: options.timeoutMs,
    shell: false
  });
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
  const env = buildVaultChildEnv({ ...safeOverrides, KUBECONFIG: kubePath }, options.baseEnv);
  return runner({
    command: tool,
    args: Array.isArray(request.args) ? request.args.map(String) : [],
    env,
    cwd: request.cwd,
    stdin: request.stdin,
    timeoutMs: options.timeoutMs,
    shell: false
  });
}

async function injectAkSk(
  payload: VaultAkSkPayload,
  request: VaultRunRequest,
  runner: VaultSpawnRunner,
  options: VaultInjectorOptions
): Promise<InjectorExecResult> {
  const tool = request.tool.trim().toLowerCase();
  const baseArgs = Array.isArray(request.args) ? request.args.map(String) : [];
  const safeOverrides = sanitizeUserEnvOverrides(request.envOverrides);
  const awsExtra: Record<string, string> = {
    ...safeOverrides,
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
  return runner({
    command,
    args,
    env: buildVaultChildEnv(awsExtra, options.baseEnv),
    cwd: request.cwd,
    stdin: request.stdin,
    timeoutMs: options.timeoutMs,
    shell: false
  });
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
    return runner({
      command: 'curl',
      args: ['-K', '-', ...baseArgs],
      env: buildVaultChildEnv(safeOverrides, options.baseEnv),
      cwd: request.cwd,
      stdin: `header = "${escapeCurlConfigValue(headerLine)}"\n`,
      timeoutMs: options.timeoutMs,
      shell: false
    });
  }
  const tokenVal = meta.kind === 'token'
    ? (payload as VaultTokenPayload).token
    : (payload as VaultApiKeyPayload).apiKey;
  return runner({
    command: tool,
    args: baseArgs,
    env: buildVaultChildEnv({ ...safeOverrides, GH_TOKEN: tokenVal }, options.baseEnv),
    cwd: request.cwd,
    stdin: request.stdin,
    timeoutMs: options.timeoutMs,
    shell: false
  });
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
  const extra = useStdin ? safeOverrides : { ...safeOverrides, [envVarName]: payload.value };
  return runner({
    command,
    args,
    env: buildVaultChildEnv(extra, options.baseEnv),
    cwd: request.cwd,
    stdin: useStdin ? payload.value : request.stdin,
    timeoutMs: options.timeoutMs,
    shell: false
  });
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
      return await injectSshKey(payload as VaultSshKeyPayload, request, ws, runner, options);
    }
    if (meta.kind === 'username_password') {
      return await injectUsernamePassword(meta, payload as VaultUsernamePasswordPayload, request, ws, runner, options);
    }
    if (meta.kind === 'kubeconfig') {
      return await injectKubeconfig(payload as VaultKubeconfigPayload, request, ws, runner, options);
    }
    if (meta.kind === 'ak_sk') {
      return await injectAkSk(payload as VaultAkSkPayload, request, runner, options);
    }
    if (meta.kind === 'token' || meta.kind === 'api_key') {
      return await injectTokenOrApiKey(meta, payload as VaultTokenPayload | VaultApiKeyPayload, request, runner, options);
    }
    return await injectGenericSecret(payload as VaultGenericSecretPayload, request, runner, options);
  } finally {
    ws.cleanup();
  }
}
