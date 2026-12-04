/**
 * Real OS subprocess lifecycle manager and headless harness dispatcher for Konoha subagents.
 * Combines harness discovery/invocation with isolated child execution, read-only &
 * workspace propagation, timeout/AbortSignal cancellation, and orphan process cleanup.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { getCallerPathEnv, getDeployableAgentNames, normalizeAgentName } from '@konoha/kernel';
import { appendBounded, parseJsonlOutput } from './subagent_output';

interface SpawnDescriptor {
  supported: boolean;
  client: string;
  tool?: string | null;
  generic?: boolean;
  headlessBin?: string;
  error?: string;
}

export interface HarnessCommandOptions {
  agent?: string;
  prompt?: string;
  fullPrompt?: string;
  harnessBin?: string;
  readOnly?: boolean;
}

export interface HarnessCommandSpec {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

export interface SpawnCapabilityResult {
  ok: boolean;
  client: string;
  descriptor?: SpawnDescriptor;
  payload?: Record<string, unknown>;
}

export interface SpawnOptions {
  agent?: string;
  client?: string;
  task?: string;
  fullPrompt?: string;
  context?: unknown;
  constraints?: string | null;
  skills?: string[];
  projectPath?: string;
  cwd?: string;
  taskDir?: string | null;
  sessionId?: string | null;
  flowHash?: string | null;
  taskId?: string | null;
  autoReport?: boolean;
  dispatchId?: string | null;
  execute?: boolean;
  harnessBin?: string;
  pathEnv?: string;
  timeoutMs?: number;
  killGraceMs?: number;
  signal?: AbortSignal;
  piSubagentSupported?: boolean;
  [key: string]: unknown;
}

type SpawnedChild = ChildProcessByStdio<Writable, Readable, Readable>;

interface PreparedSpawnSpec {
  normalizedAgent: string;
  capability: SpawnCapabilityResult;
  projectPath: string;
  effectiveCwd: string;
  readOnly: boolean;
  timeoutMs: number;
  graceMs: number;
  useHarnessBinary: boolean;
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
  stdinPayload: string | null;
}

function _requireModule<T>(candidates: readonly string[]): T {
  for (const candidate of candidates) {
    try {
      return require(candidate) as T;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  throw new Error(`Module unreachable (tried ${candidates.join(', ')})`);
}

const { isReadOnlyAgent } = (require('@konoha/domain') as { agentFileSafety: { isReadOnlyAgent: (agent: string) => boolean } }).agentFileSafety;
const { resolveSpawnDescriptor, buildUnsupportedSpawnPayload } = _requireModule<{
  resolveSpawnDescriptor: (client: string, options?: Record<string, unknown>) => SpawnDescriptor;
  buildUnsupportedSpawnPayload: (client: string, reason: string) => Record<string, unknown>;
}>(['./lazy_subagent', '../../src/mcp/lazy_subagent']);
const { reportFromAgent } = _requireModule<{ reportFromAgent: (args: Record<string, unknown>) => string }>([
  './memory_project_context',
  '../../src/mcp/memory_project_context'
]);

function _resolveWorkerScript(): string {
  const local = path.join(__dirname, 'subagent_worker.js');
  return fs.existsSync(local) ? local : path.resolve(__dirname, '..', '..', 'src', 'mcp', 'subagent_worker.js');
}

export const WORKER_SCRIPT = _resolveWorkerScript();
export const DEFAULT_TIMEOUT_MS = 120000;
export const KILL_GRACE_MS = 300;

/** Harness binaries in preference order paired with their registered client key. */
export const HARNESS_PATH_ORDER: ReadonlyArray<readonly [string, string]> = Object.freeze([
  ['omp', 'omp'], ['claude', 'claude'], ['codex', 'codex'], ['cursor', 'cursor-agent'],
  ['opencode', 'opencode'], ['commandcode', 'command-code'], ['antigravity', 'agy'], ['pi', 'pi']
]);

/** Harness client key -> headless binary that can run a prompt non-interactively. */
export const HARNESS_BINARIES: Readonly<Record<string, string>> = Object.freeze({
  claude: 'claude', cursor: 'cursor-agent', codex: 'codex', opencode: 'opencode',
  commandcode: 'command-code', omp: 'omp', antigravity: 'agy', pi: 'pi'
});

/** Fallback executable names searched per client (primary name first). */
export const HARNESS_BINARY_CANDIDATES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  claude: ['claude'],
  cursor: ['cursor-agent', 'agent'],
  codex: ['codex'],
  opencode: ['opencode'],
  commandcode: ['command-code', 'commandcode'],
  omp: ['omp'],
  antigravity: ['agy', 'antigravity'],
  pi: ['pi']
});

const activeChildren = new Set<SpawnedChild>();
let shutdownHooksRegistered = false;

function _isExecutableCandidate(candidate: string, isWindows: boolean): boolean {
  try {
    const stat = fs.statSync(candidate);
    // POSIX has no PATHEXT: a non-executable sibling file would turn a valid lookup into EACCES.
    return stat.isFile() && (isWindows || (stat.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

export function findExecutableOnPath(bin: string, pathEnv?: string): string | null {
  const isWindows = process.platform === 'win32';
  const exts = isWindows ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const rawPath = typeof pathEnv === 'string' ? pathEnv : getCallerPathEnv();
  for (const dir of rawPath.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext);
      if (_isExecutableCandidate(candidate, isWindows)) return candidate;
    }
  }
  return null;
}

export function resolveHarnessBinary(client: string, pathEnv?: string): { bin: string; executablePath: string | null } | null {
  const canonical = canonicalClientKey(client);
  const primary = HARNESS_BINARIES[canonical];
  if (!primary) return null;
  const candidates = HARNESS_BINARY_CANDIDATES[canonical] || [primary];
  const isWindows = process.platform === 'win32';
  const exts = isWindows ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const rawPath = typeof pathEnv === 'string' ? pathEnv : getCallerPathEnv();
  // Search PATH directories in order so a higher-precedence alias (`agent` / `commandcode`) wins
  // over a lower-precedence primary binary while keeping primary-first priority within one dir.
  for (const dir of rawPath.split(path.delimiter)) {
    if (!dir) continue;
    for (const cand of candidates) {
      for (const ext of exts) {
        const candidate = path.join(dir, cand + ext);
        if (_isExecutableCandidate(candidate, isWindows)) return { bin: cand, executablePath: candidate };
      }
    }
  }
  return { bin: primary, executablePath: null };
}

export function resolveInstalledHarnessClient(pathEnv?: string): string | null {
  for (const [client] of HARNESS_PATH_ORDER) {
    if (resolveHarnessBinary(client, pathEnv)?.executablePath) return client;
  }
  return null;
}

export function canonicalClientKey(client?: string | null): string {
  const key = typeof client === 'string' ? client.toLowerCase().trim() : '';
  if (key === 'claudecode') return 'claude';
  if (key === 'pi-dev' || key === 'pi.dev') return 'pi';
  return key;
}

function _isReadOnlySpawnTarget(agent: unknown): boolean {
  const norm = normalizeAgentName(typeof agent === 'string' ? agent.replace(/^@+/, '').replace(/^mcp[_-]/i, '') : agent);
  return isReadOnlyAgent(norm) || norm === 'chunin';
}

/**
 * Windows installs npm/pnpm CLIs as `.cmd` shims, and Node refuses to spawn `.cmd`/`.bat`
 * without a shell (EINVAL since the CVE-2024-27980 fix). cmd.exe treats newlines as command
 * separators, so newlines are flattened to spaces on this route only.
 */
function _windowsShimSpec(binPath: string, args: string[]): HarnessCommandSpec {
  const quote = (value: string): string => `"${value.replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;
  const line = [binPath, ...args].map(quote).join(' ');
  return { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true };
}

function _platformHarnessSpec(spec: HarnessCommandSpec): HarnessCommandSpec {
  const command = path.isAbsolute(spec.command) ? spec.command : (findExecutableOnPath(spec.command) || spec.command);
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(command)) return { ...spec, command };
  return _windowsShimSpec(command, spec.args);
}

function _roleSystemPrompt(agent: string, readOnly: boolean): string {
  return `You are the Konoha @${agent} subagent.${readOnly ? ' Operate strictly read-only.' : ''}`;
}

function harnessInvocation(client: string, options: HarnessCommandOptions = {}): HarnessCommandSpec | null {
  const { agent = 'anbu', prompt, fullPrompt, harnessBin, readOnly } = options;
  const canonicalClient = canonicalClientKey(client);
  const resolvedBin = harnessBin ? { bin: harnessBin } : resolveHarnessBinary(canonicalClient);
  const bin = resolvedBin?.bin || HARNESS_BINARIES[canonicalClient];
  if (!bin) return null;
  const message = fullPrompt || prompt || '';
  const rolePrompt = _roleSystemPrompt(agent, Boolean(readOnly));

  switch (canonicalClient) {
    case 'claude': {
      const args = ['-p', message, '--output-format', 'json', '--append-system-prompt', rolePrompt];
      if (readOnly) args.push('--disallowedTools', 'Write,Edit,Bash,NotebookEdit,Agent', '--permission-mode', 'plan');
      return { command: bin, args };
    }
    case 'codex':
      return { command: bin, args: ['exec', '--json', ...(readOnly ? ['--sandbox', 'read-only'] : []), message] };
    case 'opencode':
      return { command: bin, args: ['run', '--format', 'json', '--agent', agent, message] };
    case 'omp':
      // OMP rejects `--agent` (exit 2), so specialist identity travels via appended system prompt.
      return { command: bin, args: ['-p', '--mode', 'json', '--no-session', '--append-system-prompt', rolePrompt, message] };
    case 'cursor':
      return { command: bin, args: ['-p', message, '--output-format', 'json', ...(readOnly ? ['--mode', 'plan'] : [])] };
    case 'commandcode':
      return { command: bin, args: ['-p', message, '--output-format', 'json', ...(readOnly ? ['--permission-mode', 'plan'] : [])] };
    case 'antigravity':
      return { command: bin, args: ['-p', message, '--output-format', 'json', ...(readOnly ? ['--mode', 'plan'] : [])] };
    case 'pi':
      return {
        command: bin,
        args: ['-p', '--mode', 'json', '--no-session', '--append-system-prompt', rolePrompt, ...(readOnly ? ['--tools', 'read,grep,find,ls'] : []), message]
      };
    default:
      return null;
  }
}

export { harnessInvocation as buildRawHarnessInvocation };

export function buildHarnessCommand(client: string, options: HarnessCommandOptions = {}): HarnessCommandSpec | null {
  const spec = harnessInvocation(client, options);
  return spec ? _platformHarnessSpec(spec) : null;
}

function _mergeOpenCodeChildConfig(existingRaw: string | undefined, agent: string): string {
  let base: Record<string, unknown> = {};
  if (typeof existingRaw === 'string' && existingRaw.trim()) {
    try {
      const parsed = JSON.parse(existingRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = parsed as Record<string, unknown>;
      }
    } catch { /* replace unparseable override with clean child block */ }
  }
  const existingAgents = (base.agent && typeof base.agent === 'object' && !Array.isArray(base.agent))
    ? (base.agent as Record<string, unknown>)
    : {};
  const existingTarget = (existingAgents[agent] && typeof existingAgents[agent] === 'object')
    ? (existingAgents[agent] as Record<string, unknown>)
    : {};
  return JSON.stringify({
    ...base,
    agent: { ...existingAgents, [agent]: { ...existingTarget, mode: 'all' } }
  });
}

export function buildChildEnv(
  agent: string,
  projectPath: string,
  cwd: string,
  client?: string,
  meta?: { taskDir?: string | null; taskId?: string | null; dispatchId?: string | null }
): NodeJS.ProcessEnv {
  const readOnly = _isReadOnlySpawnTarget(agent);
  const canonical = canonicalClientKey(client || 'cli');
  const env: NodeJS.ProcessEnv = { ...process.env };
  env.KONOHA_IS_CHILD_WORKER = '1';
  env.KONOHA_CHILD_AGENT = agent;
  env.KONOHA_CHILD_CLIENT = client || 'cli';
  if (canonical && canonical !== 'cli' && canonical !== 'universal') {
    env.KONOHA_CLIENT = canonical === 'claude' ? 'claudecode' : canonical;
  }
  env.KONOHA_READONLY = readOnly ? '1' : '0';
  env.KONOHA_READ_ONLY = readOnly ? '1' : '0';
  if (projectPath) {
    env.KONOHA_WORKSPACE = projectPath;
    env.WORKSPACE_ROOT = projectPath;
  }
  if (cwd) env.KONOHA_WORKTREE = cwd;
  if (meta?.taskDir) env.KONOHA_TASK_DIR = meta.taskDir;
  if (meta?.taskId) env.KONOHA_TASK_ID = meta.taskId;
  if (meta?.dispatchId) env.KONOHA_DISPATCH_ID = meta.dispatchId;
  if (canonical === 'claude') {
    // Allow spawning nested headless Claude Code child workers cleanly.
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
  }
  if (canonical === 'opencode') {
    // Deployed OpenCode Konoha profiles use mode:"subagent", which `opencode run --agent` falls back from unless overridden to "all".
    env.OPENCODE_CONFIG_CONTENT = _mergeOpenCodeChildConfig(env.OPENCODE_CONFIG_CONTENT, agent);
  }
  return env;
}

export function validateSpawnCapability(client = 'cli', options: SpawnOptions = {}): SpawnCapabilityResult {
  const raw = typeof client === 'string' ? client : '';
  const key = (raw || 'cli').toLowerCase().trim();
  const wantsChildProcess = Boolean(options.execute || options.harnessBin);
  if (key === 'cli' && !wantsChildProcess) {
    return { ok: true, client: 'cli', descriptor: { supported: true, client: 'cli', tool: null, generic: true } };
  }
  // `cli`/`universal` mean "no harness identified"; for real child spawns, pick the installed binary.
  // Explicit non-Antigravity clients never fall back to omp via HARNESS_PATH_ORDER.
  const effectiveKey = (key === 'cli' || key === 'universal') && wantsChildProcess
    ? (resolveInstalledHarnessClient(options.pathEnv) || key)
    : canonicalClientKey(key);
  if (wantsChildProcess) {
    // Headless child execution requires the harness CLI binary, not an in-session subagent tool.
    const resolved = options.harnessBin ? { bin: options.harnessBin, executablePath: options.harnessBin } : resolveHarnessBinary(effectiveKey, options.pathEnv);
    const bin = resolved?.bin || HARNESS_BINARIES[effectiveKey];
    if (!bin) {
      return { ok: false, client: effectiveKey, payload: buildUnsupportedSpawnPayload(effectiveKey, `No headless harness invocation configured for "${effectiveKey}".`) };
    }
    if (!options.harnessBin && options.execute && !resolved?.executablePath) {
      return {
        ok: false,
        client: effectiveKey,
        payload: {
          ...buildUnsupportedSpawnPayload(effectiveKey, `Harness binary "${bin}" for client "${effectiveKey}" is not installed on PATH.`),
          error_code: 'HARNESS_BINARY_NOT_FOUND'
        }
      };
    }
    return { ok: true, client: effectiveKey, descriptor: { supported: true, client: effectiveKey, tool: null, generic: true, headlessBin: bin } };
  }
  const descriptor = resolveSpawnDescriptor(effectiveKey, options);
  if (!descriptor.supported) {
    return { ok: false, client: effectiveKey, payload: buildUnsupportedSpawnPayload(effectiveKey, descriptor.error || '') };
  }
  return { ok: true, client: descriptor.client, descriptor };
}

/**
 * Windows `.cmd` harnesses run under `cmd.exe`, so killing the wrapper alone orphans the child.
 * `/T` tears down the process tree on Windows; POSIX signals already reach the child directly.
 */
export function windowsKillInvocation(pid: number | undefined, force = false): HarnessCommandSpec {
  const system32 = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'taskkill.exe') : null;
  const taskkill = system32 && fs.existsSync(system32) ? system32 : 'taskkill';
  return { command: taskkill, args: ['/pid', String(pid ?? ''), '/T', ...(force ? ['/F'] : [])] };
}

function _killProcessTree(child: SpawnedChild, force: boolean): void {
  if (!child.pid || !Number.isInteger(child.pid) || child.pid <= 1) return;
  if (process.platform !== 'win32') {
    child.kill(force ? 'SIGKILL' : 'SIGTERM');
    return;
  }
  const { command, args } = windowsKillInvocation(child.pid, force);
  spawnSync(command, args, { windowsHide: true, stdio: 'ignore', timeout: 10000 });
}

function terminateChildGracefully(child: SpawnedChild | null | undefined, graceMs = KILL_GRACE_MS): void {
  if (!child || child.killed || child.exitCode !== null || child.signalCode !== null) return;
  try { _killProcessTree(child, false); } catch { /* ignore ESRCH */ }
  const killTimer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try { _killProcessTree(child, true); } catch { /* ignore ESRCH */ }
    }
  }, graceMs);
  if (typeof killTimer.unref === 'function') killTimer.unref();
}

function registerParentShutdownHooks(): void {
  if (shutdownHooksRegistered) return;
  shutdownHooksRegistered = true;
  const cleanup = (): void => {
    for (const child of activeChildren) terminateChildGracefully(child, 50);
  };
  process.once('exit', cleanup);
  process.once('SIGINT', cleanup);
  process.once('SIGTERM', cleanup);
}

export function getActiveChildCount(): number {
  return activeChildren.size;
}

function _injectPendingAdvisorSteers(
  taskDir: string | null | undefined,
  normalizedAgent: string,
  constraints: string | null
): string | null {
  if (!taskDir) return constraints;
  try {
    const steering = _requireModule<{
      peekPendingAdvisorSteers: (dir: string, agent: string) => Array<{ id: string }>;
      acknowledgeAdvisorSteers: (dir: string, agent: string, ids: string[]) => void;
      formatSteerInjectionBlock: (pending: Array<{ id: string }>) => string;
    }>(['../workflow/kage-reviewer/advisor_steering', '../../src/workflow/kage-reviewer/advisor_steering']);
    const pending = steering.peekPendingAdvisorSteers(taskDir, normalizedAgent);
    if (pending.length === 0) return constraints;
    const steerBlock = steering.formatSteerInjectionBlock(pending);
    steering.acknowledgeAdvisorSteers(taskDir, normalizedAgent, pending.map((s) => s.id));
    return [steerBlock, constraints].filter(Boolean).join('\n\n');
  } catch {
    return constraints;
  }
}

function _prepareSpawnSpec(options: SpawnOptions): { ok: true; spec: PreparedSpawnSpec } | { ok: false; payload: Record<string, unknown> } {
  const normalizedAgent = normalizeAgentName(options.agent || '');
  const validAgents = getDeployableAgentNames().filter((n) => n !== 'sannin');
  if (!validAgents.includes(normalizedAgent)) {
    return {
      ok: false,
      payload: { ok: false, status: 'error', error_code: 'INVALID_AGENT', error: `Unknown or non-worker subagent "${options.agent}". Supported workers: ${validAgents.join(', ')}` }
    };
  }
  const capability = validateSpawnCapability(options.client || 'cli', options);
  if (!capability.ok) return { ok: false, payload: capability.payload || {} };
  if (options.signal?.aborted) {
    return {
      ok: false,
      payload: {
        ok: false, status: 'aborted', aborted: true, agent: normalizedAgent, client: capability.client,
        spawn_state: 'directive_only', error_code: 'SPAWN_ABORTED', error: 'Subagent spawn cancelled before launch.'
      }
    };
  }

  const projectPath = options.projectPath ? path.resolve(options.projectPath) : process.cwd();
  const workDir = options.cwd ? path.resolve(options.cwd) : projectPath;
  const effectiveCwd = fs.existsSync(workDir) ? workDir : process.cwd();
  const readOnly = _isReadOnlySpawnTarget(normalizedAgent);
  const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const graceMs = typeof options.killGraceMs === 'number' && Number.isFinite(options.killGraceMs) && options.killGraceMs > 0
    ? options.killGraceMs : KILL_GRACE_MS;
  const mergedConstraints = _injectPendingAdvisorSteers(options.taskDir, normalizedAgent, options.constraints || null);
  const useHarnessBinary = Boolean(options.execute || options.harnessBin);

  if (useHarnessBinary) {
    const basePrompt = options.task || '';
    const contextHeader: string[] = [];
    if (!options.fullPrompt && (options.context || options.taskDir || options.taskId || (options.skills && options.skills.length > 0))) {
      contextHeader.push(`[Konoha Subagent] @${normalizedAgent} | mode=${readOnly ? 'read-only' : 'workspace-write'}`);
      if (options.taskId) contextHeader.push(`task_id=${options.taskId}`);
      if (options.taskDir) contextHeader.push(`task_dir=${options.taskDir}`);
      if (options.skills?.length) contextHeader.push(`skills=${options.skills.join(', ')}`);
      if (options.context) contextHeader.push(`context: ${String(options.context).slice(0, 300)}`);
    }
    const baseFullPrompt = options.fullPrompt || (contextHeader.length > 0 ? `${contextHeader.join('\n')}\n\n${basePrompt}` : basePrompt);
    const prefix = mergedConstraints ? `${mergedConstraints}\n\n` : '';
    const cmdSpec = buildHarnessCommand(capability.client, {
      agent: normalizedAgent, prompt: `${prefix}${basePrompt}`.trim(), fullPrompt: `${prefix}${baseFullPrompt}`.trim(),
      harnessBin: options.harnessBin, readOnly
    });
    if (!cmdSpec) {
      return { ok: false, payload: buildUnsupportedSpawnPayload(capability.client, `No headless harness invocation configured for "${capability.client}".`) };
    }
    return {
      ok: true,
      spec: {
        normalizedAgent, capability, projectPath, effectiveCwd, readOnly, timeoutMs, graceMs, useHarnessBinary: true,
        command: cmdSpec.command, args: cmdSpec.args, windowsVerbatimArguments: Boolean(cmdSpec.windowsVerbatimArguments), stdinPayload: null
      }
    };
  }

  return {
    ok: true,
    spec: {
      normalizedAgent, capability, projectPath, effectiveCwd, readOnly, timeoutMs, graceMs, useHarnessBinary: false,
      command: process.execPath, args: [WORKER_SCRIPT],
      stdinPayload: JSON.stringify({
        agent: normalizedAgent, task: options.task || '', context: options.context || null, constraints: mergedConstraints,
        skills: Array.isArray(options.skills) ? options.skills : [], projectPath, cwd: effectiveCwd,
        taskDir: options.taskDir || null, sessionId: options.sessionId || null, flowHash: options.flowHash || null,
        taskId: options.taskId || null, client: capability.client, autoReport: Boolean(options.autoReport),
        dispatchId: options.dispatchId || null, parentPid: process.pid
      })
    }
  };
}

function _buildFailureExitResult(input: {
  aborted: boolean; timedOut: boolean; code: number | null; signal: NodeJS.Signals | null;
  elapsedMs: number; stdout: string; stderr: string; normalizedAgent: string; client: string;
  childPid: number | undefined; timeoutMs: number;
}): Record<string, unknown> | null {
  const { aborted, timedOut, code, signal, elapsedMs, stdout, stderr, normalizedAgent, client, childPid, timeoutMs } = input;
  if (!aborted && !timedOut && code === 0) return null;
  const kind = aborted
    ? { status: 'aborted', flagKey: 'aborted', errorCode: 'SPAWN_ABORTED', error: `Subagent "${normalizedAgent}" was cancelled via AbortSignal.` }
    : timedOut
      ? { status: 'timeout', flagKey: 'timed_out', errorCode: 'SPAWN_TIMEOUT', error: `Subagent "${normalizedAgent}" exceeded ${timeoutMs}ms execution timeout.` }
      : { status: 'failed', flagKey: null, errorCode: 'SPAWN_NONZERO_EXIT', error: `Subagent "${normalizedAgent}" exited with code ${code}${stderr ? `: ${stderr.trim().slice(0, 240)}` : ''}` };

  return {
    ok: false, status: kind.status,
    // Fixed vocabulary: directive_only | completed | failed.
    spawn_state: 'failed',
    ...(kind.flagKey ? { [kind.flagKey]: true } : {}),
    agent: normalizedAgent, client, child_pid: childPid, exit_code: code, signal,
    elapsed_ms: elapsedMs, stdout, stderr, error_code: kind.errorCode, error: kind.error
  };
}

function _resolveChildAutoReport(input: {
  useHarnessBinary: boolean; options: SpawnOptions; normalizedAgent: string;
  client: string; childPid: number | undefined; projectPath: string; parsed: Record<string, unknown>;
}): { autoReported: boolean; reportEvidence: unknown } {
  const { useHarnessBinary, options, normalizedAgent, client, childPid, projectPath, parsed } = input;
  const autoReported = Boolean(parsed.auto_reported);
  const reportEvidence = parsed.report_evidence;
  if (!useHarnessBinary || !options.autoReport || !options.taskDir) return { autoReported, reportEvidence };
  try {
    const taskSnippet = typeof options.task === 'string' ? options.task.slice(0, 120) : '';
    const reportRaw = reportFromAgent({
      agent_name: normalizedAgent,
      summary: `Child specialist @${normalizedAgent} completed task on client=${client}: ${taskSnippet}`,
      status: 'completed',
      validation: [`child_spawn_verified:${normalizedAgent}:${client}:pid_${childPid} (exit 0)`],
      task_dir: options.taskDir, task_id: options.taskId || path.basename(options.taskDir),
      dispatch_id: options.dispatchId || undefined, project_path: projectPath
    });
    return { autoReported: true, reportEvidence: JSON.parse(reportRaw) };
  } catch {
    return { autoReported: false, reportEvidence };
  }
}

function _writeChildStdin(child: SpawnedChild, stdinPayload: string | null): void {
  try {
    if (stdinPayload !== null) child.stdin.end(stdinPayload);
    else child.stdin.end();
  } catch { /* ignore broken pipe on fast exit */ }
}

function _executeSpawnSpec(spec: PreparedSpawnSpec, options: SpawnOptions, childEnv: NodeJS.ProcessEnv, startedAt: number): Promise<Record<string, unknown>> {
  const { normalizedAgent, capability, projectPath, effectiveCwd, readOnly, timeoutMs, graceMs, useHarnessBinary, command, args, stdinPayload, windowsVerbatimArguments } = spec;
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const outState = { bytes: 0 };
    const errState = { bytes: 0 };

    let child: SpawnedChild;
    try {
      child = spawn(command, args, {
        cwd: effectiveCwd, env: childEnv, shell: false, windowsHide: true,
        ...(windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        stdio: ['pipe', 'pipe', 'pipe']
      }) as SpawnedChild;
    } catch (spawnErr) {
      resolve({
        ok: false, status: 'error', agent: normalizedAgent, client: capability.client,
        error_code: 'SPAWN_LAUNCH_FAILED', error: spawnErr instanceof Error ? spawnErr.message : String(spawnErr)
      });
      return;
    }

    activeChildren.add(child);
    const childPid = child.pid;
    const onAbort = (): void => { aborted = true; terminateChildGracefully(child, graceMs); };
    let timeoutTimer: NodeJS.Timeout | null = null;
    const finish = (result: Record<string, unknown>): void => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      options.signal?.removeEventListener('abort', onAbort);
      activeChildren.delete(child);
      resolve(result);
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    timeoutTimer = setTimeout(() => { timedOut = true; terminateChildGracefully(child, graceMs); }, timeoutMs);
    if (typeof timeoutTimer.unref === 'function') timeoutTimer.unref();

    child.stdout.on('data', (chunk: Buffer) => appendBounded(outChunks, chunk, outState));
    child.stderr.on('data', (chunk: Buffer) => appendBounded(errChunks, chunk, errState));
    child.on('error', (err: NodeJS.ErrnoException) => {
      finish({
        ok: false, status: 'error', agent: normalizedAgent, client: capability.client, child_pid: childPid || null,
        elapsed_ms: Date.now() - startedAt, spawn_state: 'failed',
        error_code: err.code === 'ENOENT' ? 'HARNESS_BINARY_NOT_FOUND' : 'SPAWN_PROCESS_ERROR', error: err.message
      });
    });

    child.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      const elapsedMs = Date.now() - startedAt;
      const stdout = Buffer.concat(outChunks).toString('utf8');
      const stderr = Buffer.concat(errChunks).toString('utf8');
      const failed = _buildFailureExitResult({
        aborted, timedOut, code, signal, elapsedMs, stdout, stderr, normalizedAgent, client: capability.client, childPid, timeoutMs
      });
      if (failed) { finish(failed); return; }

      const jsonl = parseJsonlOutput(stdout);
      const parsed = (jsonl.last || {}) as Record<string, unknown>;
      const { autoReported, reportEvidence } = _resolveChildAutoReport({
        useHarnessBinary, options, normalizedAgent, client: capability.client, childPid, projectPath, parsed
      });
      finish({
        ...parsed, ok: true, status: (typeof parsed.status === 'string' && parsed.status) || 'completed',
        spawn_state: 'completed', agent: normalizedAgent, client: capability.client, child_pid: parsed.child_pid || childPid,
        parent_pid: process.pid, effective_cwd: parsed.effective_cwd || effectiveCwd, read_only_enforced: readOnly,
        exit_code: 0, elapsed_ms: elapsedMs, jsonl_events: jsonl.events, raw_stdout: stdout, raw_stderr: stderr,
        auto_reported: autoReported, report_evidence: reportEvidence, task_context_received: Boolean(options.task)
      });
    });

    _writeChildStdin(child, stdinPayload);
  });
}

export async function spawnSubagent(options: SpawnOptions = {}): Promise<Record<string, unknown>> {
  const prepared = _prepareSpawnSpec(options);
  if (!prepared.ok) return prepared.payload;
  registerParentShutdownHooks();
  const childEnv = buildChildEnv(
    prepared.spec.normalizedAgent,
    prepared.spec.projectPath,
    prepared.spec.effectiveCwd,
    prepared.spec.capability.client,
    { taskDir: options.taskDir, taskId: options.taskId, dispatchId: options.dispatchId }
  );
  return _executeSpawnSpec(prepared.spec, options, childEnv, Date.now());
}

export async function spawnParallelSubagents(
  dispatches: SpawnOptions[] = [],
  sharedOptions: SpawnOptions = {}
): Promise<Record<string, unknown>> {
  if (!Array.isArray(dispatches) || dispatches.length === 0) return { ok: true, parallel: true, results: [] };
  const client = sharedOptions.client || 'cli';
  const capability = validateSpawnCapability(client, sharedOptions);
  if (!capability.ok) return { ok: false, parallel: true, ...capability.payload, results: [] };

  const results = await Promise.all(
    dispatches.map((entry) => spawnSubagent({ ...sharedOptions, ...entry, client: entry.client || client }))
  );
  return { ok: results.every((r) => Boolean(r?.ok)), parallel: true, client: capability.client, results };
}
