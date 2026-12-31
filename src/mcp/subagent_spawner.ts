/**
 * Real OS subprocess lifecycle manager and headless harness dispatcher for Konoha subagents.
 * Combines harness discovery/invocation with isolated child execution, read-only &
 * workspace propagation, timeout/AbortSignal cancellation, and orphan process cleanup.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { assertValidTaskLanguageContract, extractStatusLanguageMetadata, formatLanguageContractAnchor, getDeployableAgentNames, normalizeAgentName, swallow } from '@konoha/kernel';
import { appendBounded, parseJsonlOutput, sanitizeSubagentPayload } from './subagent_output';
import {
  HARNESS_PATH_ORDER, HARNESS_BINARIES, HARNESS_BINARY_CANDIDATES, canonicalClientKey,
  findExecutableOnPath, resolveHarnessBinary, resolveInstalledHarnessClient, harnessInvocation,
  buildHarnessCommand, windowsKillInvocation, mergeOpenCodeChildConfig, resolveClaudeFallbackModels,
  isModelNotFoundExit, extractStructuredSpawnError, serializeSpawnContext,
  type HarnessCommandOptions, type HarnessCommandSpec
} from './subagent_spawner_harness';

export {
  HARNESS_PATH_ORDER, HARNESS_BINARIES, HARNESS_BINARY_CANDIDATES, canonicalClientKey,
  findExecutableOnPath, resolveHarnessBinary, resolveInstalledHarnessClient, buildHarnessCommand,
  windowsKillInvocation, harnessInvocation as buildRawHarnessInvocation,
  type HarnessCommandOptions, type HarnessCommandSpec
};

interface SpawnDescriptor { supported: boolean; client: string; tool?: string | null; generic?: boolean; headlessBin?: string; error?: string; }
export interface SpawnCapabilityResult { ok: boolean; client: string; descriptor?: SpawnDescriptor; payload?: Record<string, unknown>; }
export interface SpawnOptions {
  agent?: string; client?: string; task?: string; fullPrompt?: string; context?: unknown; constraints?: string | null;
  skills?: string[]; projectPath?: string; cwd?: string; taskDir?: string | null; sessionId?: string | null;
  flowHash?: string | null; taskId?: string | null; autoReport?: boolean; dispatchId?: string | null;
  execute?: boolean; harnessBin?: string; pathEnv?: string; timeoutMs?: number; killGraceMs?: number;
  signal?: AbortSignal; piSubagentSupported?: boolean; model?: string; languageContract?: unknown; [key: string]: unknown;
}
type SpawnedChild = ChildProcessByStdio<Writable, Readable, Readable>;
interface PreparedSpawnSpec {
  normalizedAgent: string; capability: SpawnCapabilityResult; projectPath: string; effectiveCwd: string;
  readOnly: boolean; timeoutMs: number; graceMs: number; useHarnessBinary: boolean; command: string; args: string[];
  windowsVerbatimArguments?: boolean; stdinPayload: string | null; promptText?: string; fullPromptText?: string;
  resolvedModel?: string | null; pendingSteerAck?: { taskDir: string; ackIds: string[] } | null;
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

const activeChildren = new Set<SpawnedChild>();
let shutdownHooksRegistered = false;

function _isReadOnlySpawnTarget(agent: unknown): boolean {
  const norm = normalizeAgentName(typeof agent === 'string' ? agent.replace(/^@+/, '').replace(/^mcp[_-]/i, '') : agent);
  return isReadOnlyAgent(norm) || norm === 'chunin';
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
  env.KONOHA_AGENT = agent;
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
    // The child runs its own Claude session id; keep the parent session visible so
    // SDLC evidence and the activity feed do not fall back to an unattributed session.
    const parentSession = (env.CLAUDE_CONVERSATION_ID || env.CLAUDE_CODE_SESSION_ID || '').trim();
    if (parentSession && !env.KONOHA_PARENT_SESSION_ID) env.KONOHA_PARENT_SESSION_ID = parentSession;
    delete env.CLAUDE_CONVERSATION_ID;
    delete env.CLAUDE_CODE_SESSION_ID;
  }
  if (canonical === 'opencode') {
    env.OPENCODE_CONFIG_CONTENT = mergeOpenCodeChildConfig(env.OPENCODE_CONFIG_CONTENT, agent, readOnly);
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
  const effectiveKey = (key === 'cli' || key === 'universal') && wantsChildProcess
    ? (resolveInstalledHarnessClient(options.pathEnv) || key)
    : canonicalClientKey(key);
  if (wantsChildProcess) {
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

function _killProcessTree(child: SpawnedChild, force: boolean): void {
  if (!child.pid || !Number.isInteger(child.pid) || child.pid <= 1) return;
  if (process.platform !== 'win32') {
    const sig: NodeJS.Signals = force ? 'SIGKILL' : 'SIGTERM';
    try {
      process.kill(-child.pid, sig);
    } catch (groupErr) {
      swallow(groupErr, 'subagent_spawner:kill_process_group');
      try { child.kill(sig); } catch (killErr) { swallow(killErr, 'subagent_spawner:kill_child_fallback'); }
    }
    return;
  }
  const { command, args } = windowsKillInvocation(child.pid, force);
  spawnSync(command, args, { windowsHide: true, stdio: 'ignore', timeout: 10000 });
}

function terminateChildGracefully(child: SpawnedChild | null | undefined, graceMs = KILL_GRACE_MS): void {
  if (!child) return;
  const alreadyExited = child.killed || child.exitCode !== null || child.signalCode !== null;
  if (!alreadyExited) {
    try { _killProcessTree(child, false); } catch (err) { swallow(err, 'subagent_spawner:sigterm_tree'); }
  }
  const killTimer = setTimeout(() => {
    if (process.platform !== 'win32' && child.pid && Number.isInteger(child.pid) && child.pid > 1) {
      // Escalate to SIGKILL on the whole process group even if the leader exited,
      // so grandchildren that trapped SIGTERM cannot survive as orphans.
      try { process.kill(-child.pid, 'SIGKILL'); } catch (err) { swallow(err, 'subagent_spawner:sigkill_group'); }
    }
    if (child.exitCode === null && child.signalCode === null) {
      try { _killProcessTree(child, true); } catch (err) { swallow(err, 'subagent_spawner:sigkill_tree'); }
    }
  }, graceMs);
  if (typeof killTimer.unref === 'function') killTimer.unref();
}

function _killActiveChildren(force: boolean): void {
  for (const child of activeChildren) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    try { _killProcessTree(child, force); } catch (err) { swallow(err, 'subagent_spawner:kill_active_child'); }
  }
}

function registerParentShutdownHooks(): void {
  if (shutdownHooksRegistered) return;
  shutdownHooksRegistered = true;
  process.once('exit', () => _killActiveChildren(true));
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => {
      _killActiveChildren(false);
      try { process.kill(process.pid, sig); } catch { process.exit(sig === 'SIGINT' ? 130 : 143); }
    });
  }
}

export function getActiveChildCount(): number {
  return activeChildren.size;
}

function _collectPendingAdvisorSteers(
  taskDir: string | null | undefined,
  normalizedAgent: string,
  constraints: string | null,
  fullPrompt?: string | null
): { constraints: string | null; pendingSteerAck: { taskDir: string; ackIds: string[] } | null } {
  if (!taskDir) return { constraints, pendingSteerAck: null };
  try {
    const steering = _requireModule<{
      peekPendingAdvisorSteers: (dir: string, agent: string) => Array<{ id: string; directive?: string }>;
      formatSteerInjectionBlock: (pending: Array<{ id: string; directive?: string }>) => string;
    }>(['../workflow/kage-reviewer/advisor_steering', '../../src/workflow/kage-reviewer/advisor_steering']);
    const pending = steering.peekPendingAdvisorSteers(taskDir, normalizedAgent);
    if (pending.length === 0) return { constraints, pendingSteerAck: null };
    const existingText = `${constraints || ''}\n${fullPrompt || ''}`;
    const unseen = pending.filter((s) => {
      const directive = typeof s.directive === 'string' ? s.directive.trim() : '';
      if (s.id && existingText.includes(s.id)) return false;
      if (directive && existingText.includes(directive)) return false;
      return true;
    });
    const ackIds = pending.map((s) => s.id).filter(Boolean);
    const pendingSteerAck = ackIds.length > 0 ? { taskDir, ackIds } : null;
    if (unseen.length === 0) return { constraints, pendingSteerAck };
    const steerBlock = steering.formatSteerInjectionBlock(unseen);
    if (existingText.includes(steerBlock)) return { constraints, pendingSteerAck };
    return { constraints: [steerBlock, constraints].filter(Boolean).join('\n\n'), pendingSteerAck };
  } catch (err) {
    swallow(err, 'subagent_spawner:collect_pending_steers');
    return { constraints, pendingSteerAck: null };
  }
}

function _acknowledgePendingAdvisorSteers(
  ack: { taskDir: string; ackIds: string[] } | null | undefined,
  normalizedAgent: string
): void {
  if (!ack || !ack.taskDir || !Array.isArray(ack.ackIds) || ack.ackIds.length === 0) return;
  try {
    const steering = _requireModule<{
      acknowledgeAdvisorSteers: (dir: string, agent: string, ids: string[]) => void;
    }>(['../workflow/kage-reviewer/advisor_steering', '../../src/workflow/kage-reviewer/advisor_steering']);
    steering.acknowledgeAdvisorSteers(ack.taskDir, normalizedAgent, ack.ackIds);
  } catch (err) {
    swallow(err, 'subagent_spawner:acknowledge_steers');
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
  const explicitCwd = typeof options.cwd === 'string' && options.cwd.trim() ? path.resolve(options.cwd) : null;
  if (explicitCwd && !fs.existsSync(explicitCwd)) {
    return {
      ok: false,
      payload: {
        ok: false, status: 'error', agent: normalizedAgent, client: capability.client,
        spawn_state: 'directive_only', error_code: 'WORKTREE_CWD_MISSING',
        error: `Explicit spawn working directory does not exist: ${explicitCwd}`
      }
    };
  }
  const effectiveCwd = explicitCwd || (fs.existsSync(projectPath) ? projectPath : process.cwd());
  const readOnly = _isReadOnlySpawnTarget(normalizedAgent);
  const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const graceMs = typeof options.killGraceMs === 'number' && Number.isFinite(options.killGraceMs) && options.killGraceMs > 0
    ? options.killGraceMs : KILL_GRACE_MS;
  const { constraints: mergedConstraints, pendingSteerAck } = _collectPendingAdvisorSteers(
    options.taskDir,
    normalizedAgent,
    options.constraints || null,
    options.fullPrompt || null
  );
  const useHarnessBinary = Boolean(options.execute || options.harnessBin);
  let spawnLangContract: unknown = undefined;
  let spawnLangAnchor = '';
  if (options.languageContract !== undefined && options.languageContract !== null) {
    const valid = assertValidTaskLanguageContract(options.languageContract, undefined, 'spawnSubagent:options');
    spawnLangContract = valid;
    spawnLangAnchor = formatLanguageContractAnchor(valid);
  } else if (options.taskDir && fs.existsSync(path.join(options.taskDir, 'status.json'))) {
    const rawSt = JSON.parse(fs.readFileSync(path.join(options.taskDir, 'status.json'), 'utf8')) as Record<string, unknown>;
    const meta = extractStatusLanguageMetadata(rawSt, 'spawnSubagent:status');
    if (meta) { spawnLangContract = meta.contract; spawnLangAnchor = meta.anchor; }
  }

  if (useHarnessBinary) {
    const basePrompt = options.task || '';
    const contextHeader: string[] = [];
    const serializedContext = serializeSpawnContext(options.context);
    const canonicalClient = canonicalClientKey(capability.client);
    const lacksRoleFlag = canonicalClient === 'codex'
      || canonicalClient === 'cursor'
      || canonicalClient === 'commandcode'
      || canonicalClient === 'antigravity';
    if (!options.fullPrompt && (lacksRoleFlag || serializedContext || spawnLangAnchor || options.taskDir || options.taskId || (options.skills && options.skills.length > 0))) {
      contextHeader.push(`[Konoha Subagent] @${normalizedAgent} | mode=${readOnly ? 'read-only' : 'workspace-write'}`);
      if (spawnLangAnchor) contextHeader.push(`language_contract=${spawnLangAnchor}`);
      if (options.taskId) contextHeader.push(`task_id=${options.taskId}`);
      if (options.taskDir) contextHeader.push(`task_dir=${options.taskDir}`);
      if (options.skills?.length) contextHeader.push(`skills=${options.skills.join(', ')}`);
      if (serializedContext) contextHeader.push(`context: ${serializedContext}`);
    }
    const baseFullPrompt = options.fullPrompt || (contextHeader.length > 0 ? `${contextHeader.join('\n')}\n\n${basePrompt}` : basePrompt);
    const prefix = mergedConstraints ? `${mergedConstraints}\n\n` : '';
    const promptText = `${prefix}${basePrompt}`.trim();
    const fullPromptText = `${prefix}${baseFullPrompt}`.trim();
    const cmdSpec = buildHarnessCommand(capability.client, {
      agent: normalizedAgent, prompt: promptText, fullPrompt: fullPromptText,
      harnessBin: options.harnessBin, pathEnv: options.pathEnv, readOnly,
      model: typeof options.model === 'string' ? options.model : undefined,
      projectPath, cwd: effectiveCwd
    });
    if (!cmdSpec) {
      return { ok: false, payload: buildUnsupportedSpawnPayload(capability.client, `No headless harness invocation configured for "${capability.client}".`) };
    }
    return {
      ok: true,
      spec: {
        normalizedAgent, capability, projectPath, effectiveCwd, readOnly, timeoutMs, graceMs, useHarnessBinary: true,
        command: cmdSpec.command, args: cmdSpec.args, windowsVerbatimArguments: Boolean(cmdSpec.windowsVerbatimArguments),
        stdinPayload: cmdSpec.stdinPayload ?? null, promptText, fullPromptText,
        resolvedModel: cmdSpec.resolvedModel ?? null, pendingSteerAck
      }
    };
  }

  return {
    ok: true,
    spec: {
      normalizedAgent, capability, projectPath, effectiveCwd, readOnly, timeoutMs, graceMs, useHarnessBinary: false,
      command: process.execPath, args: [WORKER_SCRIPT],
      pendingSteerAck,
      stdinPayload: JSON.stringify({
        agent: normalizedAgent, task: options.task || '', context: options.context || null, constraints: mergedConstraints,
        skills: Array.isArray(options.skills) ? options.skills : [], projectPath, cwd: effectiveCwd,
        taskDir: options.taskDir || null, sessionId: options.sessionId || null, flowHash: options.flowHash || null,
        taskId: options.taskId || null, client: capability.client, autoReport: Boolean(options.autoReport),
        dispatchId: options.dispatchId || null, parentPid: process.pid,
        ...(spawnLangContract ? { language_contract: spawnLangContract, language_anchor: spawnLangAnchor } : {})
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
  const detail = extractStructuredSpawnError(stdout, stderr);
  const kind = aborted
    ? { status: 'aborted', flagKey: 'aborted', errorCode: 'SPAWN_ABORTED', error: `Subagent "${normalizedAgent}" was cancelled via AbortSignal.` }
    : timedOut
      ? { status: 'timeout', flagKey: 'timed_out', errorCode: 'SPAWN_TIMEOUT', error: `Subagent "${normalizedAgent}" exceeded ${timeoutMs}ms execution timeout.` }
      : { status: 'failed', flagKey: null, errorCode: 'SPAWN_NONZERO_EXIT', error: `Subagent "${normalizedAgent}" exited with code ${code}${detail ? `: ${detail}` : ''}` };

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
  } catch (err) {
    swallow(err, 'subagent_spawner:auto_report');
    return { autoReported: false, reportEvidence };
  }
}

function _writeChildStdin(child: SpawnedChild, stdinPayload: string | null): void {
  try {
    if (stdinPayload !== null) child.stdin.end(stdinPayload);
    else child.stdin.end();
  } catch (err) {
    swallow(err, 'subagent_spawner:write_stdin');
  }
}

function _beginLiveChildHeartbeat(spec: PreparedSpawnSpec, options: SpawnOptions): { kernel: typeof import('@konoha/kernel'); token: import('@konoha/kernel').LiveExecutionToken | null } | null {
  try {
    const kernel = require('@konoha/kernel') as typeof import('@konoha/kernel');
    kernel.recordLiveAgentHandoff('sannin', spec.normalizedAgent, {
      tool: 'spawnSubagent',
      task_id: String(options.taskId || ''),
      detail: String(options.task || '').slice(0, 120)
    });
    const token = kernel.beginLiveToolExecution({
      agent: spec.normalizedAgent,
      client: spec.capability.client,
      sessionId: String(options.sessionId || ''),
      workspaceRoot: spec.effectiveCwd || spec.projectPath,
      tool: spec.useHarnessBinary ? `spawn:${spec.capability.client}` : 'subagent_worker',
      source: 'subagent_spawner'
    });
    return { kernel, token };
  } catch (err) {
    swallow(err, 'subagent_spawner:begin_heartbeat');
    return null;
  }
}

type LiveHeartbeat = { kernel: typeof import('@konoha/kernel'); token: import('@konoha/kernel').LiveExecutionToken | null } | null;

function _endLiveChildHeartbeat(heartbeat: LiveHeartbeat, result: Record<string, unknown>): void {
  if (!heartbeat?.token) return;
  try {
    const ok = Boolean(result.ok);
    const detail = !ok ? { needsLook: true, detail: String(result.error || result.error_code || 'spawn failed').slice(0, 120) } : undefined;
    heartbeat.kernel.endLiveToolExecution(heartbeat.token, ok, detail);
  } catch (err) {
    swallow(err, 'subagent_spawner:end_heartbeat');
  }
}

function _destroyChildStreams(child: SpawnedChild): void {
  try { child.stdin?.destroy(); } catch (err) { swallow(err, 'subagent_spawner:destroy_stdin'); }
  try { child.stdout?.destroy(); } catch (err) { swallow(err, 'subagent_spawner:destroy_stdout'); }
  try { child.stderr?.destroy(); } catch (err) { swallow(err, 'subagent_spawner:destroy_stderr'); }
}

function _spawnOnce(spec: PreparedSpawnSpec, options: SpawnOptions, childEnv: NodeJS.ProcessEnv, startedAt: number): Promise<Record<string, unknown>> {
  const { normalizedAgent, capability, projectPath, effectiveCwd, readOnly, timeoutMs, graceMs, useHarnessBinary, command, args, stdinPayload, windowsVerbatimArguments } = spec;
  const heartbeat = _beginLiveChildHeartbeat(spec, options);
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
        detached: process.platform !== 'win32',
        ...(windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        stdio: ['pipe', 'pipe', 'pipe']
      }) as SpawnedChild;
    } catch (spawnErr) {
      const failPayload = sanitizeSubagentPayload({
        ok: false, status: 'error', agent: normalizedAgent, client: capability.client,
        error_code: 'SPAWN_LAUNCH_FAILED', error: spawnErr instanceof Error ? spawnErr.message : String(spawnErr)
      }, { toolName: 'spawnSubagent', sessionId: options.sessionId });
      _endLiveChildHeartbeat(heartbeat, failPayload);
      resolve(failPayload);
      return;
    }

    child.stdin.on('error', () => { /* handled via child close/error */ });
    if (child.pid && spec.pendingSteerAck) {
      _acknowledgePendingAdvisorSteers(spec.pendingSteerAck, normalizedAgent);
      spec.pendingSteerAck = null;
    }

    activeChildren.add(child);
    const childPid = child.pid;
    const onAbort = (): void => { aborted = true; terminateChildGracefully(child, graceMs); };
    let timeoutTimer: NodeJS.Timeout | null = null;
    let closeFallbackTimer: NodeJS.Timeout | null = null;
    const finish = (result: Record<string, unknown>): void => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (closeFallbackTimer) clearTimeout(closeFallbackTimer);
      options.signal?.removeEventListener('abort', onAbort);
      activeChildren.delete(child);
      const safeResult = sanitizeSubagentPayload(result, { toolName: 'spawnSubagent', sessionId: options.sessionId });
      _endLiveChildHeartbeat(heartbeat, safeResult);
      resolve(safeResult);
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

    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (!timedOut && !aborted) return;
      _destroyChildStreams(child);
      closeFallbackTimer = setTimeout(() => {
        if (settled) return;
        const failed = _buildFailureExitResult({
          aborted, timedOut, code, signal, elapsedMs: Date.now() - startedAt,
          stdout: Buffer.concat(outChunks).toString('utf8'), stderr: Buffer.concat(errChunks).toString('utf8'),
          normalizedAgent, client: capability.client, childPid, timeoutMs
        });
        if (failed) finish(failed);
      }, 250);
      if (typeof closeFallbackTimer.unref === 'function') closeFallbackTimer.unref();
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
      const resolvedOk = typeof parsed.ok === 'boolean' ? parsed.ok : true;
      finish({
        ...parsed, ok: resolvedOk,
        status: (typeof parsed.status === 'string' && parsed.status) || (resolvedOk ? 'completed' : 'failed'),
        spawn_state: resolvedOk ? 'completed' : 'failed', agent: normalizedAgent, client: capability.client, child_pid: parsed.child_pid || childPid,
        parent_pid: process.pid, effective_cwd: parsed.effective_cwd || effectiveCwd, read_only_enforced: readOnly,
        exit_code: 0, elapsed_ms: elapsedMs, jsonl_events: jsonl.events, raw_stdout: stdout, raw_stderr: stderr,
        auto_reported: autoReported, report_evidence: reportEvidence, task_context_received: Boolean(options.task)
      });
    });

    _writeChildStdin(child, stdinPayload);
  });
}

async function _executeSpawnSpec(spec: PreparedSpawnSpec, options: SpawnOptions, childEnv: NodeJS.ProcessEnv, startedAt: number): Promise<Record<string, unknown>> {
  const first = await _spawnOnce(spec, options, childEnv, startedAt);
  if (
    first.ok ||
    !spec.useHarnessBinary ||
    canonicalClientKey(spec.capability.client) !== 'claude' ||
    first.aborted ||
    first.timed_out ||
    !isModelNotFoundExit(String(first.stdout || ''), String(first.stderr || ''))
  ) {
    return first;
  }

  const modelIdx = spec.args.indexOf('--model');
  const failedModel = spec.resolvedModel || (modelIdx !== -1 ? spec.args[modelIdx + 1] : null);
  const combinedOutput = `${String(first.stdout || '')}\n${String(first.stderr || '')}`;
  const fallbacks = resolveClaudeFallbackModels(
    { model: typeof options.model === 'string' ? options.model : undefined, projectPath: spec.projectPath, cwd: spec.effectiveCwd },
    failedModel,
    combinedOutput
  );
  if (fallbacks.length === 0) return first;

  let lastResult = first;
  for (const fallbackModel of fallbacks) {
    if (options.signal?.aborted) break;
    const retryCmd = buildHarnessCommand(spec.capability.client, {
      agent: spec.normalizedAgent,
      prompt: spec.promptText ?? options.task ?? '',
      fullPrompt: spec.fullPromptText ?? options.fullPrompt,
      harnessBin: options.harnessBin,
      pathEnv: options.pathEnv,
      readOnly: spec.readOnly,
      model: fallbackModel,
      projectPath: spec.projectPath,
      cwd: spec.effectiveCwd
    });
    if (!retryCmd) continue;
    const attempt = await _spawnOnce(
      {
        ...spec,
        command: retryCmd.command,
        args: retryCmd.args,
        windowsVerbatimArguments: Boolean(retryCmd.windowsVerbatimArguments),
        stdinPayload: retryCmd.stdinPayload ?? null,
        resolvedModel: retryCmd.resolvedModel ?? fallbackModel
      },
      options,
      childEnv,
      Date.now()
    );
    lastResult = attempt;
    if (
      attempt.ok ||
      attempt.aborted ||
      attempt.timed_out ||
      !isModelNotFoundExit(String(attempt.stdout || ''), String(attempt.stderr || ''))
    ) {
      return attempt;
    }
  }
  return lastResult;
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
