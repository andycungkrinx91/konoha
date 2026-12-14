/**
 * Human & automation CLI broker execution helper for `konoha vault run`.
 *
 * Syntax:
 *   konoha vault run <alias> --tool <tool> [options] [-- <args...>]
 *
 * Security invariants:
 *   - Rejects forbidden secret flags (`--secret`, `--password`, `--token`, etc.) before `--`.
 *   - Routes every invocation through `runVaultBroker` (pre-decryption policy, allowlisted env,
 *     SSRF guards, ephemeral zero-wipe workspaces, two-way secret scrubbing, audit logging).
 *   - Prompts for HITL confirmation only on a genuine human interactive TTY (never in CI or agent envs).
 */

'use strict';

import type { VaultRunRequest } from '@konoha/contracts';
import { dbFacade } from '@konoha/kernel';
import { runVaultBroker } from '@konoha/domain/vault';
import type { VaultBrokerOptions, VaultHitlApprover } from '@konoha/domain/vault';

const VALID_HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);

export interface VaultRunCliDeps {
  readStdinAll: () => Promise<string>;
  assertNoSecretCliFlags: (args: string[]) => void;
  failCli: (message: string) => never;
  confirmPrompt: (question: string, defaultVal?: boolean) => Promise<boolean>;
  logError: (message: string) => void;
  ciBlockEnvVars: readonly string[];
  agentBlockEnvVars: readonly string[];
}

interface ParsedRunOptions {
  credentialName: string;
  tool: string;
  targetHost?: string;
  cwd?: string;
  timeoutMs?: number;
  injectMode?: 'env' | 'stdin';
  httpMethod?: VaultRunRequest['httpMethod'];
  httpPath?: string;
  httpHeaders: Record<string, string>;
  httpBody?: string;
  stdinText?: string;
  useStdinPipe: boolean;
  envOverrides: Record<string, string>;
  childArgs: string[];
  jsonOutput: boolean;
  helpRequested?: boolean;
}

const VALUE_FLAGS = new Set([
  '--credential', '--tool', '--target', '--host', '--cwd', '--timeout-ms',
  '--inject-mode', '--method', '--path', '--header', '--body', '--stdin',
  '--env', '--arg'
]);

function splitFlagAndValue(
  optionArgs: readonly string[],
  index: number
): { flag: string; inline: boolean; value: string | undefined; nextIndex: number } {
  const tok = optionArgs[index];
  const eq = tok.indexOf('=');
  if (eq > 0 && tok.startsWith('--')) {
    return {
      flag: tok.slice(0, eq),
      inline: true,
      value: tok.slice(eq + 1),
      nextIndex: index
    };
  }
  return {
    flag: tok,
    inline: false,
    value: index + 1 < optionArgs.length ? optionArgs[index + 1] : undefined,
    nextIndex: index + 1
  };
}

function isHumanTtyEnvironment(deps: VaultRunCliDeps): boolean {
  if (!process.stdin?.isTTY || !process.stdout?.isTTY) return false;
  for (const key of deps.ciBlockEnvVars) {
    if (process.env[key]) return false;
  }
  for (const key of deps.agentBlockEnvVars) {
    if (process.env[key]) return false;
  }
  return true;
}

function parseVaultRunArgs(args: readonly string[], deps: VaultRunCliDeps): ParsedRunOptions {
  const dashIdx = args.indexOf('--');
  const optionArgs = dashIdx >= 0 ? args.slice(0, dashIdx) : [...args];
  const passthroughArgs = dashIdx >= 0 ? args.slice(dashIdx + 1) : [];

  let credentialName = '';
  let tool = '';
  let targetHost: string | undefined;
  let cwd: string | undefined;
  let timeoutMs: number | undefined;
  let injectMode: 'env' | 'stdin' | undefined;
  let httpMethod: VaultRunRequest['httpMethod'];
  let httpPath: string | undefined;
  const httpHeaders: Record<string, string> = {};
  let httpBody: string | undefined;
  let stdinText: string | undefined;
  let useStdinPipe = false;
  const envOverrides: Record<string, string> = {};
  const extraArgs: string[] = [];
  let jsonOutput = false;

  for (let i = 0; i < optionArgs.length; i += 1) {
    const tok = optionArgs[i];
    if (!tok.startsWith('-')) {
      if (!credentialName) {
        credentialName = tok.trim();
        continue;
      }
      deps.failCli(`Unexpected positional argument "${tok}". Pass tool arguments after "--".`);
    }
    if (tok === '--help' || tok === '-h') {
      return {
        credentialName: '',
        tool: '',
        httpHeaders: {},
        envOverrides: {},
        childArgs: [],
        useStdinPipe: false,
        jsonOutput: false,
        helpRequested: true
      };
    }
    if (tok === '--json') {
      jsonOutput = true;
      continue;
    }
    if (tok === '--stdin-pipe') {
      useStdinPipe = true;
      continue;
    }

    const parsed = splitFlagAndValue(optionArgs, i);
    if (!VALUE_FLAGS.has(parsed.flag)) {
      deps.assertNoSecretCliFlags([tok]);
      deps.failCli(`Unknown option "${parsed.flag}" for "konoha vault run".`);
    }
    if (parsed.value === undefined) {
      deps.failCli(`Option "${parsed.flag}" requires a value.`);
    }
    i = parsed.nextIndex;
    const val = parsed.value;

    if (parsed.flag === '--credential') credentialName = val.trim();
    else if (parsed.flag === '--tool') tool = val.trim();
    else if (parsed.flag === '--target' || parsed.flag === '--host') targetHost = val.trim();
    else if (parsed.flag === '--cwd') cwd = val;
    else if (parsed.flag === '--timeout-ms') {
      const ms = Number(val);
      if (!Number.isFinite(ms) || ms <= 0) deps.failCli(`Invalid --timeout-ms "${val}".`);
      timeoutMs = ms;
    } else if (parsed.flag === '--inject-mode') {
      if (val !== 'env' && val !== 'stdin') deps.failCli(`Invalid --inject-mode "${val}" (expected env or stdin).`);
      injectMode = val;
    } else if (parsed.flag === '--method') {
      const upper = val.trim().toUpperCase();
      if (!VALID_HTTP_METHODS.has(upper)) deps.failCli(`Invalid HTTP --method "${val}".`);
      httpMethod = upper as VaultRunRequest['httpMethod'];
    } else if (parsed.flag === '--path') {
      httpPath = val;
    } else if (parsed.flag === '--header') {
      const colon = val.indexOf(':');
      const headerName = colon > 0 ? val.slice(0, colon).trim() : '';
      if (colon <= 0 || !headerName) deps.failCli(`Invalid --header "${val}" (expected "Name: Value").`);
      httpHeaders[headerName] = val.slice(colon + 1).trim();
    } else if (parsed.flag === '--body') {
      httpBody = val;
    } else if (parsed.flag === '--stdin') {
      stdinText = val;
    } else if (parsed.flag === '--env') {
      const eq = val.indexOf('=');
      if (eq <= 0) deps.failCli(`Invalid --env "${val}" (expected "KEY=VALUE").`);
      envOverrides[val.slice(0, eq)] = val.slice(eq + 1);
    } else if (parsed.flag === '--arg') {
      extraArgs.push(val);
    }
  }

  if (!credentialName || !tool) {
    deps.failCli('Usage: konoha vault run <alias> --tool <tool> [--target <host>] [--cwd <dir>] [-- <args...>]');
  }

  return {
    credentialName,
    tool,
    ...(targetHost ? { targetHost } : {}),
    ...(cwd ? { cwd } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
    ...(injectMode ? { injectMode } : {}),
    ...(httpMethod ? { httpMethod } : {}),
    ...(httpPath ? { httpPath } : {}),
    httpHeaders,
    ...(httpBody !== undefined ? { httpBody } : {}),
    ...(stdinText !== undefined ? { stdinText } : {}),
    useStdinPipe,
    envOverrides,
    childArgs: [...extraArgs, ...passthroughArgs],
    jsonOutput
  };
}

/** Execute `konoha vault run` via the Zero-Leakage Credential Vault broker. */
export async function handleCliRun(args: string[], deps: VaultRunCliDeps): Promise<void> {
  const opts = parseVaultRunArgs(args, deps);
  if (opts.helpRequested) {
    process.stdout.write([
      'Usage: konoha vault run <alias> --tool <tool> [options] [-- <args...>]',
      '',
      'Options:',
      '  --credential <name>      Credential alias (or pass as first positional arg)',
      '  --tool <tool>            Tool or HTTP target (e.g. ssh, curl, http)',
      '  --target, --host <host>  Target host for policy/SSRF verification',
      '  --cwd <dir>              Working directory for child command',
      '  --timeout-ms <ms>        Execution timeout in milliseconds',
      '  --inject-mode <mode>     Injection mode: env or stdin',
      '  --method <verb>          HTTP method (GET, POST, PUT, PATCH, DELETE, HEAD)',
      '  --path <path>            HTTP request path',
      '  --header <Name: Value>   HTTP header (repeatable)',
      '  --body <text>            HTTP request body',
      '  --stdin <text>           Pass text to child stdin',
      '  --stdin-pipe             Read child stdin from standard input',
      '  --env <KEY=VALUE>        Extra environment override (repeatable)',
      '  --arg <value>            Extra child argument (repeatable)',
      '  --json                   Emit structured JSON output',
      '  -h, --help               Show this help message'
    ].join('\n') + '\n');
    return;
  }
  const pipedStdin = opts.useStdinPipe ? await deps.readStdinAll() : opts.stdinText;

  const request: VaultRunRequest = {
    credentialName: opts.credentialName,
    tool: opts.tool,
    ...(opts.targetHost ? { targetHost: opts.targetHost } : {}),
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    ...(pipedStdin !== undefined ? { stdin: pipedStdin } : {}),
    ...(Object.keys(opts.envOverrides).length > 0 ? { envOverrides: opts.envOverrides } : {}),
    ...(opts.childArgs.length > 0 ? { args: opts.childArgs } : {}),
    ...(opts.httpMethod ? { httpMethod: opts.httpMethod } : {}),
    ...(opts.httpPath ? { httpPath: opts.httpPath } : {}),
    ...(Object.keys(opts.httpHeaders).length > 0 ? { httpHeaders: opts.httpHeaders } : {}),
    ...(opts.httpBody !== undefined ? { httpBody: opts.httpBody } : {}),
    actorClient: 'cli'
  };

  let hitlApprover: VaultHitlApprover | undefined;
  if (!opts.useStdinPipe && !opts.jsonOutput && isHumanTtyEnvironment(deps)) {
    hitlApprover = async (ctx) => {
      const targetPart = ctx.targetHost ? ` -> ${ctx.targetHost}` : '';
      const approved = await deps.confirmPrompt(
        `Approve vault credential "${ctx.credentialName}" for ${ctx.tool}${targetPart} (${ctx.commandSummary})?`,
        false
      );
      return approved ? 'approved' : 'rejected';
    };
  }

  const brokerOpts: VaultBrokerOptions = {
    ...(opts.injectMode ? { injectMode: opts.injectMode } : {}),
    ...(hitlApprover ? { hitlApprover } : {})
  };

  const conn = dbFacade.getConnection(null, false);
  let res: Awaited<ReturnType<typeof runVaultBroker>>;
  try {
    res = await runVaultBroker(conn, request, brokerOpts);
  } finally {
    conn.close();
  }

  if (opts.jsonOutput) {
    process.stdout.write(`${JSON.stringify({
      ok: res.ok,
      decision: res.decision,
      exit_code: res.exitCode,
      stdout: res.stdout,
      stderr: res.stderr,
      redaction_hits: res.redactionHits,
      duration_ms: res.durationMs,
      ...(res.auditId ? { audit_id: res.auditId } : {}),
      ...(res.requiresHitl ? { hitl_required: true } : {}),
      ...(res.error ? { error: res.error } : {})
    }, null, 2)}\n`);
    if (!res.ok) {
      process.exitCode = res.exitCode && res.exitCode > 0 ? res.exitCode : 1;
    }
    return;
  }

  if (res.stdout) process.stdout.write(res.stdout.endsWith('\n') ? res.stdout : `${res.stdout}\n`);
  if (res.stderr) process.stderr.write(res.stderr.endsWith('\n') ? res.stderr : `${res.stderr}\n`);
  if (!res.ok) {
    if (res.error) deps.logError(res.error);
    process.exitCode = res.exitCode && res.exitCode > 0 ? res.exitCode : 1;
  }
}
