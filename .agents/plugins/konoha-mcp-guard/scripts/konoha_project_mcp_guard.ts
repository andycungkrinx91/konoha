#!/usr/bin/env node
'use strict';

/**
 * scripts/konoha_project_mcp_guard.ts
 *
 * Project-scoped TypeScript CLI guardrail for all 8 coding agent harnesses.
 * Reads JSON hook payloads from stdin (or --json), evaluates them strictly
 * against the Konoha-repository-only guardrail, prints the harness-native JSON
 * decision, and optionally exits non-zero when --exit-on-deny is passed.
 *
 * A denial is a decision point. `--hitl` turns it into a three-way prompt:
 * block and try the Konoha route, accept the risk under a scoped exception, or
 * cancel. Harness hooks never prompt — they stay fail-closed — so the
 * interactive path is opt-in and its exceptions are what the hook honours.
 */

const fs = require('node:fs');
const path = require('node:path');

interface CliOptions {
  harness: string;
  json: string | null;
  cwd: string | null;
  repoRoot: string | null;
  exitOnDeny: boolean;
  hitl: boolean;
  ttlMinutes: number | null;
  justification: string | null;
  acceptWithRisk: boolean;
  listExceptions: boolean;
  revokeExceptions: boolean;
}

interface GuardrailEvalOptions {
  harness: string;
  cwd?: string;
  repoRoot?: string;
}

interface GuardrailExceptionEntry {
  id: string;
  code: string;
  tool: string;
  path: string;
  expires_at: string;
  accepted_by: string;
}

interface GuardrailResult {
  allowed: boolean;
  code: string;
  reason: string;
  harness: string;
  repo_root?: string | null;
}

interface GuardrailModuleApi {
  SUPPORTED_HARNESSES: readonly string[];
  normalizeHarness: (harness: unknown) => string;
  findKonohaRepoRoot: (candidate: unknown) => string | null;
  evaluateProjectMcpGuardrail: (payload: Record<string, unknown>, opts: GuardrailEvalOptions) => GuardrailResult;
  formatHarnessDecision: (harness: string, evalResult: GuardrailResult) => Record<string, unknown>;
  describeGuardrailRemediation: (code: string) => string;
  readGuardrailExceptions: (repoRoot: string) => GuardrailExceptionEntry[];
  revokeGuardrailExceptions: (repoRoot: string) => number;
  recordGuardrailException: (repoRoot: string, opts: Record<string, unknown>) => GuardrailExceptionEntry;
}

interface HitlModuleApi {
  runHitlSession: (opts: Record<string, unknown>) => Promise<{ evaluation: GuardrailResult }>;
  hasControllingTerminal: () => boolean;
}

/**
 * Resolve a file under dist/src/ (or src/ / dist/) whether executed from
 * scripts/, symlinked, or copied inside .agents/plugins/konoha-mcp-guard/scripts/.
 */
function _resolveSrcModule<T>(relativePath: string): T {
  const fileNames = relativePath.endsWith('.js')
    ? [relativePath, relativePath.replace(/\.js$/, '.ts')]
    : [relativePath];
  const subDirs = [path.join('dist', 'src'), 'dist', 'src'];
  const tryRoot = (root: string): T | null => {
    for (const sub of subDirs) {
      for (const fileName of fileNames) {
        const candidate = path.join(root, sub, fileName);
        if (fs.existsSync(candidate)) return require(candidate) as T;
      }
    }
    return null;
  };
  const staticRoots = [
    path.resolve(__dirname, '..'),
    path.resolve(__dirname, '..', '..', '..', '..'),
    path.resolve(__dirname, '..', '..')
  ];
  for (const root of staticRoots) {
    const hit = tryRoot(root);
    if (hit) return hit;
  }
  for (const startDir of [__dirname, process.cwd()]) {
    let dir = path.resolve(startDir);
    for (let depth = 0; depth < 16 && dir; depth++) {
      const hit = tryRoot(dir);
      if (hit) return hit;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error(`Cannot locate dist/src/${relativePath} from Konoha project MCP guard.`);
}

const guardrail = _resolveSrcModule<GuardrailModuleApi>('project_konoha_mcp_guardrail.js');
const {
  SUPPORTED_HARNESSES,
  normalizeHarness,
  findKonohaRepoRoot,
  evaluateProjectMcpGuardrail,
  formatHarnessDecision,
  describeGuardrailRemediation,
  readGuardrailExceptions,
  revokeGuardrailExceptions
} = guardrail;

function _parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    harness: process.env.KONOHA_CLIENT || process.env.KONOHA_HARNESS || 'antigravity',
    json: null,
    cwd: null,
    repoRoot: null,
    exitOnDeny: false,
    hitl: false,
    ttlMinutes: null,
    justification: null,
    acceptWithRisk: false,
    listExceptions: false,
    revokeExceptions: false
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if ((a === '--harness' || a === '--client') && argv[i + 1]) {
      opts.harness = argv[++i];
    } else if (a === '--json' && argv[i + 1]) {
      opts.json = argv[++i];
    } else if (a === '--cwd' && argv[i + 1]) {
      opts.cwd = argv[++i];
    } else if (a === '--repo-root' && argv[i + 1]) {
      opts.repoRoot = argv[++i];
    } else if (a === '--ttl-minutes' && argv[i + 1]) {
      opts.ttlMinutes = Number(argv[++i]);
    } else if (a === '--justification' && argv[i + 1]) {
      opts.justification = argv[++i];
    } else if (a === '--exit-on-deny') {
      opts.exitOnDeny = true;
    } else if (a === '--hitl') {
      opts.hitl = true;
    } else if (a === '--accept-with-risk') {
      opts.acceptWithRisk = true;
      opts.hitl = true;
    } else if (a === '--list-exceptions') {
      opts.listExceptions = true;
    } else if (a === '--revoke-exceptions') {
      opts.revokeExceptions = true;
    }
  }
  return opts;
}

function _readStdinSafe(): string {
  try {
    if (process.stdin.isTTY) return '';
    return fs.readFileSync(0, 'utf8') as string;
  } catch {
    return '';
  }
}

function _parsePayload(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function _resolveRepoRoot(opts: CliOptions): string | null {
  if (opts.repoRoot) return path.resolve(opts.repoRoot);
  return findKonohaRepoRoot(opts.cwd || process.cwd());
}

function _emitListExceptions(repoRoot: string): number {
  const entries = readGuardrailExceptions(repoRoot);
  if (!entries.length) {
    process.stdout.write('No active guardrail exceptions.\n');
    return 0;
  }
  process.stdout.write(`Active guardrail exceptions (${entries.length}):\n`);
  for (const e of entries) {
    process.stdout.write(`  ${e.id}  ${e.code}  tool=${e.tool}  path=${e.path}  expires=${e.expires_at}  by=${e.accepted_by}\n`);
  }
  return 0;
}

async function _runHitl(
  opts: CliOptions,
  evalResult: GuardrailResult,
  repoRoot: string,
  payload: Record<string, unknown>
): Promise<number> {
  const { runHitlSession, hasControllingTerminal } = _resolveSrcModule<HitlModuleApi>('guardrail_hitl.js');

  if (opts.acceptWithRisk || opts.justification) {
    const { recordGuardrailException } = guardrail;
    if (!opts.justification || opts.justification.trim().length < 8) {
      process.stderr.write('--accept-with-risk requires --justification "why this risk is acceptable".\n');
      return 2;
    }
    const toolInput = (payload.tool_input as Record<string, unknown> | undefined) || {};
    const targetPath = String(toolInput.path || toolInput.file_path || '');
    try {
      recordGuardrailException(repoRoot, {
        code: evalResult.code,
        tool: payload.tool_name || payload.toolName || payload.tool || '*',
        targetPath,
        justification: opts.justification,
        harness: evalResult.harness,
        ttlMs: (typeof opts.ttlMinutes === 'number' && Number.isFinite(opts.ttlMinutes) && opts.ttlMinutes > 0
          ? opts.ttlMinutes
          : 30) * 60 * 1000
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`${msg}\n`);
      return 2;
    }
    const reEvaluated = evaluateProjectMcpGuardrail(payload, { harness: evalResult.harness, repoRoot });
    process.stdout.write(`${JSON.stringify(formatHarnessDecision(evalResult.harness, reEvaluated))}\n`);
    return reEvaluated.allowed ? 0 : 2;
  }

  if (!hasControllingTerminal()) {
    process.stderr.write(`${evalResult.reason}\n`);
    process.stderr.write(`Another way: ${describeGuardrailRemediation(evalResult.code)}\n`);
    process.stderr.write('No TTY available, so the call is blocked. Re-run interactively, or accept the risk explicitly with --accept-with-risk --justification "...".\n');
    return 2;
  }

  const session = await runHitlSession({
    payload,
    harness: evalResult.harness,
    repoRoot,
    ttlMinutes: opts.ttlMinutes,
    justification: opts.justification
  });
  const response = formatHarnessDecision(evalResult.harness, session.evaluation);
  process.stdout.write(`${JSON.stringify(response)}\n`);
  return session.evaluation.allowed ? 0 : 2;
}

function runCli(argv: string[] = process.argv): {
  evalResult: GuardrailResult | null;
  response: Record<string, unknown> | null;
  exitCode?: number;
  hitl?: Promise<number>;
} {
  const opts = _parseArgs(argv);
  const harness = normalizeHarness(opts.harness);
  const raw = opts.json || _readStdinSafe();

  const payload = _parsePayload(raw);
  const repoRoot = _resolveRepoRoot(opts);

  if (opts.listExceptions) {
    if (!repoRoot) {
      process.stderr.write('Not inside a Konoha repository; no exception store to list.\n');
      return { evalResult: null, response: null, exitCode: 2 };
    }
    return { evalResult: null, response: null, exitCode: _emitListExceptions(repoRoot) };
  }

  if (opts.revokeExceptions) {
    if (!repoRoot) {
      process.stderr.write('Not inside a Konoha repository; no exception store to revoke.\n');
      return { evalResult: null, response: null, exitCode: 2 };
    }
    const removed = revokeGuardrailExceptions(repoRoot);
    process.stdout.write(`Revoked ${removed} guardrail exception(s).\n`);
    return { evalResult: null, response: null, exitCode: 0 };
  }

  const evalOptions: GuardrailEvalOptions = { harness };
  if (opts.cwd) evalOptions.cwd = path.resolve(opts.cwd);
  if (repoRoot) evalOptions.repoRoot = repoRoot;

  const evalResult = evaluateProjectMcpGuardrail(payload, evalOptions);

  if (opts.hitl && !evalResult.allowed) {
    const effectiveRepoRoot = repoRoot || evalResult.repo_root;
    if (!effectiveRepoRoot) {
      process.stderr.write('Not inside a Konoha repository; the project guardrail is inactive.\n');
      return { evalResult, response: null, exitCode: 2 };
    }
    return { evalResult, response: null, hitl: _runHitl(opts, evalResult, effectiveRepoRoot, payload) };
  }

  const response = formatHarnessDecision(harness, evalResult);
  process.stdout.write(`${JSON.stringify(response)}\n`);

  if (!evalResult.allowed && opts.exitOnDeny) {
    process.exitCode = 2;
  }
  return { evalResult, response, exitCode: evalResult.allowed ? 0 : (opts.exitOnDeny ? 2 : 0) };
}

if (require.main === module) {
  const result = runCli(process.argv);
  if (result.hitl) {
    result.hitl
      .then((code) => { process.exitCode = code; })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`${msg}\n`);
        process.exitCode = 2;
      });
  } else if (result.exitCode) {
    process.exitCode = result.exitCode;
  }
}

module.exports = {
  SUPPORTED_HARNESSES,
  runCli
};
