/**
 * SSH/SCP/SFTP/Rsync ephemeral credential injectors and askpass/RSYNC_RSH builders
 * for the Konoha Credentials Vault broker.
 */

'use strict';

import * as path from 'node:path';
import type {
  VaultRunRequest,
  VaultSshKeyPayload,
  VaultUsernamePasswordPayload
} from '@konoha/contracts';
import { buildVaultChildEnv } from './env.js';
import type { InjectorExecResult } from './http_injector.js';
import type { EphemeralWorkspace, VaultInjectorOptions, VaultSpawnRunner } from './injectors.js';

export type SshToolRunner = (
  runner: VaultSpawnRunner,
  command: string,
  args: string[],
  brokerExtra: Record<string, string>,
  request: VaultRunRequest,
  options: VaultInjectorOptions,
  safeOverrides: Record<string, string>,
  stdinOverride?: string
) => Promise<InjectorExecResult>;

export type BinaryResolver = (
  command: string,
  trustedEnv?: NodeJS.ProcessEnv,
  platform?: NodeJS.Platform
) => string;

export interface SshInjectionDeps {
  resolveBinary: BinaryResolver;
  runTool: SshToolRunner;
}

export interface SshExecutionContext {
  ws: EphemeralWorkspace;
  runner: VaultSpawnRunner;
  request: VaultRunRequest;
  options: VaultInjectorOptions;
  safeOverrides: Record<string, string>;
  deps: SshInjectionDeps;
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
    const script = `@echo off\r\n"${process.execPath}" -e "process.stdout.write((process.env.${envVarName}||'')+'\\n')"\r\n`;
    return ws.writePrivateFile('askpass.cmd', script, 0o700);
  }
  const script = `#!/bin/sh\nprintf '%s\\n' "$${envVarName}"\n`;
  return ws.writePrivateFile('askpass.sh', script, 0o700);
}

function quoteRsyncRshToken(token: string): string {
  if (!/[\s'"]/.test(token)) return token;
  if (!token.includes('"')) return `"${token}"`;
  if (!token.includes("'")) return `'${token}'`;
  return `"${token.replace(/"/g, '\\"')}"`;
}

function formatRsyncRsh(sshFlags: readonly string[], sshBin: string): string {
  return [sshBin, ...sshFlags].map(quoteRsyncRshToken).join(' ');
}

interface SshCommonFlagOptions {
  ws: EphemeralWorkspace;
  baseArgs: readonly string[];
  tool: string;
  targetHost?: string;
  identityPath?: string;
  username?: string;
  defaultPort?: number;
  knownHostsEntry?: string;
  batchMode?: boolean;
  extraOptions?: readonly string[];
}

function buildSshCommonFlags(opts: SshCommonFlagOptions): { flags: string[]; finalArgs: string[] } {
  const flags: string[] = ['-F', '/dev/null'];
  if (opts.identityPath) {
    flags.push('-i', opts.identityPath, '-o', 'IdentitiesOnly=yes');
  } else {
    flags.push('-o', 'IdentityFile=none');
  }
  flags.push('-o', `BatchMode=${opts.batchMode !== false ? 'yes' : 'no'}`);
  if (opts.extraOptions) {
    for (const opt of opts.extraOptions) {
      flags.push('-o', opt);
    }
  }
  if (opts.knownHostsEntry && opts.knownHostsEntry.trim()) {
    const kh = opts.knownHostsEntry.endsWith('\n') ? opts.knownHostsEntry : `${opts.knownHostsEntry}\n`;
    const khPath = opts.ws.writePrivateFile('known_hosts', kh, 0o600);
    flags.push('-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${khPath}`);
  }
  if (opts.defaultPort) {
    if (opts.tool === 'ssh' && !opts.baseArgs.includes('-p')) {
      flags.push('-p', String(opts.defaultPort));
    } else if ((opts.tool === 'scp' || opts.tool === 'sftp') && !opts.baseArgs.includes('-P')) {
      flags.push('-P', String(opts.defaultPort));
    } else if (opts.tool === 'rsync') {
      flags.push('-p', String(opts.defaultPort));
    }
  }
  let finalArgs = [...opts.baseArgs];
  const target = (opts.targetHost || '').trim();
  if (opts.tool === 'ssh' && target) {
    const hostLower = target.toLowerCase();
    const alreadyHasHost = finalArgs.some((a) => {
      const low = a.toLowerCase();
      return low === hostLower || low.endsWith(`@${hostLower}`);
    });
    if (!alreadyHasHost) {
      const dest = target.includes('@') || !opts.username ? target : `${opts.username}@${target}`;
      finalArgs = [dest, ...finalArgs];
    }
  }
  return { flags, finalArgs };
}

function buildSshInvocation(
  opts: SshCommonFlagOptions & {
    sshBin: string;
    extraEnv: Record<string, string>;
  }
): { args: string[]; extraEnv: Record<string, string> } {
  const { flags: sshFlags, finalArgs } = buildSshCommonFlags(opts);
  const isRsync = opts.tool === 'rsync';
  const args = isRsync ? [...opts.baseArgs] : [...sshFlags, ...finalArgs];
  const extraEnv: Record<string, string> = {
    ...opts.extraEnv,
    ...(isRsync ? { RSYNC_RSH: formatRsyncRsh(sshFlags, opts.sshBin) } : {})
  };
  return { args, extraEnv };
}

function resolveSshSetup(ctx: SshExecutionContext): {
  platform: NodeJS.Platform;
  tool: string;
  baseArgs: string[];
  sshBin: string;
} {
  const platform = ctx.options.platform ?? process.platform;
  const tool = ctx.request.tool.trim().toLowerCase();
  const baseArgs = Array.isArray(ctx.request.args) ? ctx.request.args.map(String) : [];
  const sshBin = ctx.deps.resolveBinary('ssh', ctx.options.baseEnv ?? process.env, platform);
  return { platform, tool, baseArgs, sshBin };
}

export async function injectSshKey(
  payload: VaultSshKeyPayload,
  ctx: SshExecutionContext
): Promise<InjectorExecResult> {
  const { ws, runner, request, options, safeOverrides, deps } = ctx;
  const { platform, tool, baseArgs, sshBin } = resolveSshSetup(ctx);
  const keyPem = `${payload.privateKeyPem.replace(/\r\n/g, '\n').trimEnd()}\n`;

  if (platform === 'win32') {
    const keyPath = ws.writePrivateFile('id_vault', keyPem, 0o600);
    const { args, extraEnv } = buildSshInvocation({
      ws,
      baseArgs,
      tool,
      targetHost: request.targetHost,
      identityPath: keyPath,
      username: payload.username,
      defaultPort: payload.defaultPort,
      knownHostsEntry: payload.knownHostsEntry,
      batchMode: true,
      sshBin,
      extraEnv: {}
    });
    return deps.runTool(runner, tool, args, extraEnv, request, options, safeOverrides);
  }

  const sockPath = path.join(ws.dir, 'agent.sock');
  const agentRes = await runner({
    command: 'ssh-agent',
    args: ['-s', '-a', sockPath],
    env: buildVaultChildEnv({}, options.baseEnv),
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
    addExtra.SSH_ASKPASS = buildAskpassScript(ws, 'KONOHA_VAULT_SSH_PASSPHRASE', platform);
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

  const { args, extraEnv } = buildSshInvocation({
    ws,
    baseArgs,
    tool,
    targetHost: request.targetHost,
    identityPath: pubKeyPath,
    username: payload.username,
    defaultPort: payload.defaultPort,
    knownHostsEntry: payload.knownHostsEntry,
    batchMode: true,
    sshBin,
    extraEnv: { SSH_AUTH_SOCK: sockPath }
  });
  return deps.runTool(runner, tool, args, extraEnv, request, options, safeOverrides);
}

export async function injectSshPassword(
  payload: VaultUsernamePasswordPayload,
  ctx: SshExecutionContext
): Promise<InjectorExecResult> {
  const { ws, runner, request, options, safeOverrides, deps } = ctx;
  const { platform, tool, baseArgs, sshBin } = resolveSshSetup(ctx);
  const askpass = buildAskpassScript(ws, 'KONOHA_VAULT_SSH_PASSWORD', platform);

  const { args, extraEnv } = buildSshInvocation({
    ws,
    baseArgs,
    tool,
    targetHost: request.targetHost,
    username: payload.username,
    batchMode: false,
    extraOptions: ['PubkeyAuthentication=no', 'PreferredAuthentications=password,keyboard-interactive'],
    sshBin,
    extraEnv: {
      SSH_ASKPASS: askpass,
      SSH_ASKPASS_REQUIRE: 'force',
      DISPLAY: ':0',
      KONOHA_VAULT_SSH_PASSWORD: payload.password
    }
  });
  return deps.runTool(runner, tool, args, extraEnv, request, options, safeOverrides);
}
