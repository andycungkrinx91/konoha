/**
 * Live Agentic Blender Session driver.
 * Spawns Blender running blender_live_worker.py, relays per-step telemetry,
 * and enforces single-instance execution via ~/.konoha/blender.lock.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { getConfigValue, globalCircuitRegistry } from '@konoha/kernel';
import { findInstalledBlenderBinary, getBlenderStatus, getDccMcpStatus } from './blender_installer';
import { resolveStageCompute, normalizeGpuBackend } from './compute_selector';
import {
  liveQueueDir, liveWorkerLogPath, rotateWorkerLog, excerptWorkerLog,
  describeVanishedRequest, redactCredentials, setStoredPidResolver
} from './blender_worker_log';

function _resolveWorkerScript(): string {
  const candidates = [
    path.join(__dirname, 'blender_live_worker.py'),
    path.resolve(__dirname, '..', '..', '..', '..', 'src', 'mcp', 'three_asset', 'blender_live_worker.py'),
    path.resolve(__dirname, '..', '..', '..', 'src', 'mcp', 'three_asset', 'blender_live_worker.py'),
    path.resolve(__dirname, '..', '..', '..', 'mcp', 'three_asset', 'blender_live_worker.py')
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

export const WORKER_SCRIPT = _resolveWorkerScript();
const _konohaRoot = process.env.KONOHA_HOME
  ? path.resolve(process.env.KONOHA_HOME)
  : path.join(process.env.HOME || process.env.USERPROFILE || os.homedir(), '.konoha');
export const LOCK_FILE = path.join(_konohaRoot, 'blender.lock');
export const TOTAL_AGENT_STEPS = 6;
const ORGANIC_ARCHETYPES = new Set(['game-creature', 'game-character']);
const ORGANIC_HINT = /\b(creature|fox|kurama|wolf|quadruped|organic|beast|fur|animal|dragon)\b/i;

export interface BlenderLockInfo { pid?: number; mode?: string; blender_version?: string; worker?: string; started_at?: number; }
export interface InspectionConfigInput { enabled?: boolean; views?: string[]; only_views?: string[]; }
export interface BlenderOutputSize { width: number; height: number; }
export interface RefinerNodeSpec { name?: string; material?: unknown; csg?: { operands?: RefinerNodeSpec[] }; [key: string]: unknown; }
export interface RefinerSpec {
  archetype?: string; palette?: unknown; nodes?: RefinerNodeSpec[]; output_size?: BlenderOutputSize;
  turnaround?: { flatStudioLighting?: boolean; [key: string]: unknown };
  symmetry?: { mirror_x?: boolean }; organic?: { metaballs?: boolean };
  [key: string]: unknown;
}
export interface BlenderWorkerConfig {
  base_glb_path: string; live_glb_path: string; live_preview_path: string;
  final_glb_path: string; preview_png_path: string; inspection_grid_path: string;
  organic: boolean; prompt: string; palette: unknown; materials: Record<string, unknown>;
  turnaround: Record<string, unknown>; flat_studio_lighting: boolean;
  gpu_backend: unknown; requested_gpu_backend: unknown; compute_mode: unknown; requested_compute_mode: unknown;
  output_size: BlenderOutputSize; inspection: ReturnType<typeof buildInspectionConfig>;
  patches: unknown[]; cycles_samples: unknown; texture_resolution: number;
  mirror_x: boolean; metaballs: boolean; enable_pbr: boolean;
}
export interface QueueRecord { fileName: string; sequence: number; }
export interface QueueDrainState { seen: Set<string>; lastSequence: number; }
export interface WorkerTelemetryPayload {
  event?: string; step_id?: string; step_number?: number; total_steps?: number;
  step_name?: string; tool_used?: string; status?: string; elapsed_ms?: number;
  purpose?: string; actual_engine?: string; requested_gpu?: boolean;
  gpu_unavailable?: boolean | null; blender_version?: string; dcc_mcp_version?: string;
  steps_executed?: number; error?: string;
  metrics?: Record<string, unknown>;
  [key: string]: unknown;
}
export interface WrappedBlenderAction {
  event: 'blender_agent_action'; job_id: string; step_id?: string; step_number?: number;
  total_steps?: number; step_name?: string; tool_used?: string; parameters: Record<string, unknown>;
  status?: string; elapsed_ms?: number; compute_mode: unknown; compute_backend: unknown;
  purpose: string; requested_gpu: unknown; actual_engine: unknown; gpu_unavailable: unknown;
  live_glb_path: string; live_png_path: string; blender_version?: string; dcc_mcp_version?: string;
  timestamp: string;
}
export interface BlenderSessionOptions {
  baseGlbPath: string; intermediateDir: string; stagingDir: string; jobId: string;
  spec?: RefinerSpec; profile?: string; prompt?: string;
  requestedComputeMode?: string; requestedGpuBackend?: string | null; preferredBackend?: string | null;
  onAction?: (action: WrappedBlenderAction) => unknown; durableRefinementRequired?: boolean;
  patches?: unknown[]; inspection?: InspectionConfigInput; outputSize?: BlenderOutputSize;
  cyclesSamples?: number; textureResolution?: number; metaballs?: boolean; mirrorX?: boolean; enablePbr?: boolean;
}

let activeBlenderProcess: ChildProcess | null = null;

function readLock(): BlenderLockInfo | null {
  try {
    if (!fs.existsSync(LOCK_FILE)) return null;
    const raw = fs.readFileSync(LOCK_FILE, 'utf-8').trim();
    if (!raw) return null;
    if (raw.startsWith('{')) return JSON.parse(raw) as BlenderLockInfo;
    return { pid: Number(raw) };
  } catch { return null; }
}

function getStoredPid(): number | null {
  const lock = readLock();
  const pid = lock ? Number(lock.pid) : NaN;
  if (!Number.isFinite(pid) || pid <= 0) return null;
  try { process.kill(pid, 0); return pid; } catch { clearLockFile(); return null; }
}

function writeLockFile(payload: BlenderLockInfo): void {
  try {
    fs.mkdirSync(path.dirname(LOCK_FILE), { recursive: true });
    fs.writeFileSync(LOCK_FILE, JSON.stringify(payload), 'utf-8');
  } catch { /* intentional best-effort fallback: Blender refinement is optional; the deterministic mesh remains valid */ }
}

function clearLockFile(): void {
  try { if (fs.existsSync(LOCK_FILE)) fs.unlinkSync(LOCK_FILE); } catch { /* intentional best-effort fallback */ }
}

export function getLiveBlenderStatus(): { running: boolean; pid: number | null; mode: string | null; blender_version?: string } {
  const lock = readLock();
  const pid = getStoredPid();
  if (pid) return { running: true, pid, mode: (lock && lock.mode) || 'live_headless', blender_version: lock?.blender_version };
  if (activeBlenderProcess && !activeBlenderProcess.killed && activeBlenderProcess.pid) {
    try {
      process.kill(activeBlenderProcess.pid, 0);
      return { running: true, pid: activeBlenderProcess.pid, mode: 'active_session' };
    } catch { activeBlenderProcess = null; }
  }
  return { running: false, pid: null, mode: null };
}

export function closeLiveBlenderSession(): { success: boolean; closed: boolean } {
  const pid = getStoredPid() || (activeBlenderProcess && activeBlenderProcess.pid);
  if (pid) { try { process.kill(pid, 'SIGTERM'); } catch { /* best-effort */ } }
  activeBlenderProcess = null;
  clearLockFile();
  return { success: true, closed: Boolean(pid) };
}

setStoredPidResolver(getStoredPid);

function isOrganicRequest(spec: RefinerSpec | undefined, prompt: string): boolean {
  const archetype = String((spec && spec.archetype) || '').toLowerCase();
  return ORGANIC_ARCHETYPES.has(archetype) || ORGANIC_HINT.test(String(prompt || ''));
}

function collectMaterialSpecs(spec: RefinerSpec | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const nodes = (spec && Array.isArray(spec.nodes)) ? spec.nodes : [];
  const walk = (list: RefinerNodeSpec[]) => {
    for (const node of list) {
      if (node.csg && Array.isArray(node.csg.operands)) { walk(node.csg.operands); continue; }
      if (node.material && node.name && !out[node.name]) out[node.name] = node.material;
    }
  };
  walk(nodes);
  return out;
}

export function buildInspectionConfig(options: {
  spec?: RefinerSpec; inspection?: InspectionConfigInput; outputSize?: BlenderOutputSize;
}): { enabled: boolean; views: string[]; only_views: string[]; output_size: BlenderOutputSize } {
  const spec = options.spec || {};
  const requested = options.inspection || {};
  const outputSize = options.outputSize || (spec && spec.output_size) || { width: 1024, height: 576 };
  const views = Array.isArray(requested.views) && requested.views.length
    ? requested.views
    : ['front', 'side', 'top', 'three_quarter'];
  return {
    enabled: requested.enabled !== false,
    views,
    only_views: Array.isArray(requested.only_views) ? requested.only_views : [],
    output_size: { width: outputSize.width, height: outputSize.height }
  };
}

function clampTextureResolution(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 2048;
  return Math.max(256, Math.min(4096, Math.round(num)));
}

export function buildWorkerConfig(options: {
  baseGlbPath: string; intermediateDir: string; stagingDir: string; spec?: RefinerSpec; prompt?: string;
  requestedComputeMode?: string; requestedGpuBackend?: string | null; preferredBackend?: string | null;
  patches?: unknown[]; inspection?: InspectionConfigInput; outputSize?: BlenderOutputSize;
  cyclesSamples?: number; textureResolution?: number; mirrorX?: boolean; metaballs?: boolean; enablePbr?: boolean;
}): BlenderWorkerConfig {
  const spec = options.spec || {};
  const prompt = options.prompt || '';
  const preferredBackend = normalizeGpuBackend(options.requestedGpuBackend || options.preferredBackend);
  const compute = resolveStageCompute(options.requestedComputeMode || 'auto', preferredBackend ? { preferredBackend } : {});
  const turnaround = (spec && spec.turnaround) || {};
  const organic = isOrganicRequest(spec, prompt);
  const inspection = buildInspectionConfig(options);
  return {
    base_glb_path: options.baseGlbPath,
    live_glb_path: path.join(options.intermediateDir, 'live_step.glb'),
    live_preview_path: path.join(options.intermediateDir, 'live_preview.png'),
    final_glb_path: path.join(options.stagingDir, 'model.glb'),
    preview_png_path: path.join(options.stagingDir, 'preview.png'),
    inspection_grid_path: path.join(options.stagingDir, 'inspection_grid.png'),
    organic,
    prompt,
    palette: (spec && spec.palette) || null,
    materials: collectMaterialSpecs(spec),
    turnaround,
    flat_studio_lighting: Boolean(turnaround.flatStudioLighting),
    gpu_backend: compute.backend,
    requested_gpu_backend: compute.preferredBackendApplied ? compute.backend : (preferredBackend || null),
    compute_mode: compute.effectiveMode,
    requested_compute_mode: compute.requestedMode,
    output_size: inspection.output_size,
    inspection,
    patches: Array.isArray(options.patches) ? options.patches : [],
    cycles_samples: options.cyclesSamples || parseInt(process.env.KONOHA_CYCLES_SAMPLES || '', 10) || getConfigValue('cycles_samples'),
    texture_resolution: clampTextureResolution(options.textureResolution ?? (spec as { texture_resolution?: unknown }).texture_resolution),
    mirror_x: Boolean(options.mirrorX ?? (spec && spec.symmetry && spec.symmetry.mirror_x)),
    metaballs: organic && Boolean(options.metaballs ?? (spec && spec.organic && spec.organic.metaballs)),
    enable_pbr: options.enablePbr !== false
  };
}

function parseTelemetryLines(buffer: string, state: { remainder: string }, onLine: (payload: WorkerTelemetryPayload) => void): void {
  const combined = state.remainder + buffer;
  const lines = combined.split('\n');
  state.remainder = lines.pop() || '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('KONOHA_BLENDER_STEP ')) continue;
    try { onLine(JSON.parse(trimmed.slice('KONOHA_BLENDER_STEP '.length)) as WorkerTelemetryPayload); } catch { /* best-effort */ }
  }
}

function streamBlenderWorker(params: {
  blenderBin: string; configPath: string; onLine: (payload: WorkerTelemetryPayload) => void;
}): Promise<{ code: number; error?: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(params.blenderBin, [
      '-b', '--factory-startup', '-noaudio', '--python-exit-code', '1',
      '--python', WORKER_SCRIPT, '--', '--batch', params.configPath
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    writeLockFile({ pid: proc.pid, mode: 'live_headless', worker: 'blender_live_worker.py', started_at: Date.now() });

    activeBlenderProcess = proc;
    const state = { remainder: '' };
    const stderrTail: string[] = [];
    proc.stdout.on('data', (chunk: Buffer) => parseTelemetryLines(chunk.toString('utf8'), state, params.onLine));
    proc.stderr.on('data', (chunk: Buffer) => {
      stderrTail.push(chunk.toString('utf8'));
      if (stderrTail.length > 40) stderrTail.shift();
    });
    let settled = false;
    const settle = (code: number | null) => {
      if (settled) return;
      settled = true;
      activeBlenderProcess = null;
      clearLockFile();
      resolve({ code: typeof code === 'number' ? code : 0, stderr: stderrTail.join('') });
    };
    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      resolve({ code: -1, error: err.message, stderr: '' });
    });
    proc.on('close', (code) => settle(code));
    proc.on('exit', (code) => { setTimeout(() => settle(code), 250); });
  });
}

export async function ensureLiveBlenderSession(options: { autoLaunch?: boolean; gui?: boolean } = {}): Promise<Record<string, unknown>> {
  if (options.autoLaunch === false) return getLiveBlenderStatus();
  const existing = getLiveBlenderStatus();
  if (existing.running) return { running: true, pid: existing.pid, mode: existing.mode, reused: true };

  const blenderBin = findInstalledBlenderBinary();
  if (!blenderBin) return { running: false, mode: 'unavailable', reason: 'No Blender executable found on this host' };
  if (!options.gui) return { running: false, mode: 'headless_available', reason: 'GUI not requested' };

  const queue = liveQueueDir();
  fs.mkdirSync(queue, { recursive: true });
  const logPath = liveWorkerLogPath();
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  rotateWorkerLog(logPath);
  const logFd = fs.openSync(logPath, 'a');
  let proc: ChildProcess;
  try {
    proc = spawn(blenderBin, ['--python', WORKER_SCRIPT, '--', '--server', queue], {
      detached: true, stdio: ['ignore', logFd, logFd], env: { ...process.env }
    });
  } finally { fs.closeSync(logFd); }
  let spawnError: string | null = null;
  proc.on('error', (error) => { spawnError = error.message; });
  proc.unref();
  writeLockFile({ pid: proc.pid, mode: 'live_gui', worker: 'blender_live_worker.py', started_at: Date.now() });
  await new Promise((resolve) => setTimeout(resolve, 4000));
  if (spawnError) { clearLockFile(); return { running: false, mode: 'spawn_failed', reason: spawnError, log_path: logPath }; }
  return { running: true, pid: proc.pid, mode: 'live_gui', queue_dir: queue, log_path: logPath };
}

export function resolveQueueRecord(fileName: string, requestId: string): QueueRecord | null {
  if (!fileName.startsWith(`${requestId}.`) || !fileName.endsWith('.output.json')) return null;
  const sequence = Number(fileName.slice(requestId.length + 1, -'.output.json'.length));
  if (!Number.isFinite(sequence)) return null;
  return { fileName, sequence };
}

export function drainQueueRecords(
  records: readonly QueueRecord[],
  state: QueueDrainState,
  accept: (record: QueueRecord) => 'delivered' | 'retry' | 'drop'
): number {
  let handled = state.lastSequence;
  const ordered = records
    .filter((record) => record.sequence > state.lastSequence && !state.seen.has(record.fileName))
    .sort((left, right) => left.sequence - right.sequence);
  for (const record of ordered) {
    const outcome = accept(record);
    if (outcome === 'retry') continue;
    state.seen.add(record.fileName);
    handled = Math.max(handled, record.sequence);
  }
  state.lastSequence = handled;
  return handled;
}

function readJsonFile(filePath: string): Record<string, unknown> | null {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>; } catch { return null; }
}

function listQueueRecords(dir: string, requestId: string): QueueRecord[] {
  try {
    return fs.readdirSync(dir)
      .map((fileName) => resolveQueueRecord(fileName, requestId))
      .filter((item): item is QueueRecord => item !== null);
  } catch { return []; }
}

export function resolveResultOutcome(result: Record<string, unknown>): { code: number; error: string | null } {
  if (result.success !== false) return { code: 0, error: null };
  const reportedError = typeof result.error === 'string' && result.error.trim();
  if (reportedError) return { code: 1, error: reportedError };
  return { code: 1, error: `Live Blender session reported failure without an error message (result: ${JSON.stringify(result).slice(0, 300)})` };
}

export async function dispatchToLiveSession(
  config: unknown,
  onLine: (payload: WorkerTelemetryPayload) => void,
  timeoutMs = 600000
): Promise<{ code: number; error: string | null }> {
  const queueRoot = liveQueueDir();
  const requestId = `req_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const queue = path.join(queueRoot, requestId);
  fs.mkdirSync(queue, { recursive: true });
  const requestPath = path.join(queue, `${requestId}.request.json`);
  const runningPath = `${requestPath}.running`;
  const resultPath = path.join(queue, `${requestId}.result.json`);
  const cancelPath = path.join(queue, `${requestId}.cancel.json`);
  fs.writeFileSync(requestPath, JSON.stringify(config), 'utf8');

  const deadline = Date.now() + timeoutMs;
  const state: QueueDrainState = { seen: new Set(), lastSequence: -1 };
  const accept = (record: QueueRecord): 'delivered' | 'retry' | 'drop' => {
    const envelope = readJsonFile(path.join(queue, record.fileName));
    if (!envelope) return 'retry';
    if (envelope.request_id !== requestId) return 'drop';
    onLine((envelope.payload || {}) as WorkerTelemetryPayload);
    return 'delivered';
  };
  const finish = (outcome: { code: number; error: string | null }) => {
    try { fs.rmSync(queue, { recursive: true, force: true }); } catch { /* best-effort */ }
    return outcome;
  };

  const pollOutcome = (): { code: number; error: string | null } | null => {
    drainQueueRecords(listQueueRecords(queue, requestId), state, accept);
    const result = readJsonFile(resultPath);
    if (result) {
      drainQueueRecords(listQueueRecords(queue, requestId), state, accept);
      return resolveResultOutcome(result);
    }
    if (fs.existsSync(cancelPath)) {
      const cancellation = readJsonFile(cancelPath);
      if (!cancellation) return { code: 1, error: 'Live Blender session request was abandoned; cancellation record is unreadable' };
      return { code: 1, error: `Live Blender session request was abandoned by the worker: ${String(cancellation.error || 'no reason reported')}` };
    }
    if (!fs.existsSync(requestPath) && !fs.existsSync(runningPath)) {
      return { code: 1, error: describeVanishedRequest('no request, running, result or cancel record in the request directory') };
    }
    if (Date.now() > deadline) {
      const logTail = excerptWorkerLog();
      const claim = fs.existsSync(runningPath) ? 'worker claimed the request but never wrote a result' : 'no worker claim was recorded';
      const message = `Live Blender session dispatch timed out (${claim}; log ${liveWorkerLogPath()})`;
      return { code: -1, error: logTail ? `${message}\nworker log tail:\n${logTail}` : message };
    }
    return null;
  };

  for (;;) {
    const outcome = pollOutcome();
    if (outcome) return finish(outcome);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

export function createStepTally() {
  const reportedIds = new Set<string>();
  let duplicates = 0;
  return {
    claim(payload: WorkerTelemetryPayload | null | undefined): boolean {
      const stepId = payload && payload.step_id;
      if (typeof stepId !== 'string' || !stepId) return false;
      if (reportedIds.has(stepId)) { duplicates += 1; return false; }
      reportedIds.add(stepId);
      return true;
    },
    duplicateCount: (): number => duplicates,
    size: (): number => reportedIds.size,
    ids: (): string[] => Array.from(reportedIds)
  };
}

export function resolveExpectedSteps(
  workerReady: WorkerTelemetryPayload | null,
  workerComplete: WorkerTelemetryPayload | null,
  actions: readonly WrappedBlenderAction[]
): number {
  const candidates = [
    workerComplete && workerComplete.steps_executed,
    workerReady && workerReady.total_steps,
    actions.length > 0 && actions[actions.length - 1].total_steps
  ];
  for (const candidate of candidates) {
    const count = Number(candidate);
    if (Number.isFinite(count) && count > 0) return count;
  }
  return TOTAL_AGENT_STEPS;
}

function wrapAction(
  payload: WorkerTelemetryPayload,
  context: {
    jobId: string; compute: Record<string, unknown>; blenderVersion: string | null; dccVersion: string | null;
    liveGlbPath: string; livePngPath: string;
  }
): WrappedBlenderAction {
  const metrics = payload.metrics || { actual_engine: payload.actual_engine };
  return {
    event: 'blender_agent_action', job_id: context.jobId,
    step_id: payload.step_id, step_number: payload.step_number, total_steps: payload.total_steps,
    step_name: payload.step_name, tool_used: payload.tool_used, parameters: metrics,
    status: payload.status, elapsed_ms: payload.elapsed_ms,
    compute_mode: context.compute.effectiveMode, compute_backend: context.compute.backend,
    purpose: payload.purpose || 'final',
    requested_gpu: payload.requested_gpu ?? metrics.requested_gpu,
    actual_engine: payload.actual_engine ?? metrics.actual_engine,
    gpu_unavailable: payload.gpu_unavailable ?? metrics.gpu_unavailable ?? null,
    live_glb_path: context.liveGlbPath, live_png_path: context.livePngPath,
    blender_version: payload.blender_version || context.blenderVersion || undefined,
    dcc_mcp_version: payload.dcc_mcp_version || context.dccVersion || undefined,
    timestamp: new Date().toISOString()
  };
}

export function resolveComputeTruth(params: {
  requestedGpu?: boolean; requestedBackend?: unknown; workerDevice?: unknown;
  workerGpuUnavailable?: boolean; workerFallbackReason?: unknown; workerError?: unknown;
} = {}): { requestedGpu: boolean; requestedBackend: string | null; device: string; gpuUnavailable: boolean; fallbackReason: string | null } {
  const backend = normalizeGpuBackend(params.requestedBackend);
  const deviceRaw = params.workerDevice === undefined || params.workerDevice === null ? null : String(params.workerDevice).toUpperCase();
  const emptyFallback = /^none of the requested backends is available/i.test(String(params.workerFallbackReason || ''));
  let device = deviceRaw;
  if (!device) device = emptyFallback ? 'CPU' : (backend || 'CPU');
  const cpu = device === 'CPU' || !device;
  const reason = params.workerFallbackReason ? String(params.workerFallbackReason) : (params.workerError ? String(params.workerError) : null);
  return {
    requestedGpu: Boolean(params.requestedGpu || backend), requestedBackend: backend, device,
    gpuUnavailable: cpu ? true : Boolean(params.workerGpuUnavailable),
    fallbackReason: cpu ? (reason || 'CPU render; no GPU backend produced the output') : (reason || null)
  };
}

function _formatSessionResult(p: {
  success: boolean; useLiveGui: boolean; workerCompleted: boolean;
  workerReady: WorkerTelemetryPayload | null;
  blenderStatus: { version: string | null }; dccStatus: { version: string | null };
  compute: Record<string, unknown>; profile: string; config: BlenderWorkerConfig;
  lastMetrics: Record<string, unknown>; computeTruth: ReturnType<typeof resolveComputeTruth>;
  expectedSteps: number; tally: ReturnType<typeof createStepTally>;
  actions: WrappedBlenderAction[]; workerError: string | null;
}): Record<string, unknown> {
  return {
    success: p.success,
    mode: p.useLiveGui ? 'live_gui' : 'live_headless',
    refinement_backend: p.workerCompleted ? 'dcc_mcp_blender' : 'deterministic_only',
    blender_version: (p.workerReady && p.workerReady.blender_version) || p.blenderStatus.version,
    dcc_mcp_version: (p.workerReady && p.workerReady.dcc_mcp_version) || p.dccStatus.version,
    compute_backend: p.computeTruth.device === 'CPU' && p.compute.backend !== 'CPU' ? 'CYCLES' : p.compute.backend,
    effective_compute_mode: p.compute.effectiveMode, profile: p.profile,
    final_glb_path: p.config.final_glb_path, preview_png_path: p.config.preview_png_path,
    live_glb_path: p.config.live_glb_path, live_png_path: p.config.live_preview_path,
    inspection_grid_path: fs.existsSync(p.config.inspection_grid_path) ? p.config.inspection_grid_path : null,
    scene_report: p.lastMetrics.scene_report || null,
    compute_device: p.computeTruth.device, requested_gpu_backend: p.computeTruth.requestedBackend,
    gpu_unavailable: p.computeTruth.gpuUnavailable, requested_gpu: p.computeTruth.requestedGpu,
    actual_engine: p.lastMetrics.actual_engine ?? null, gpu_fallback_reason: p.computeTruth.fallbackReason,
    gpu_backend_attempts: Array.isArray(p.lastMetrics.render_attempts) ? p.lastMetrics.render_attempts : null,
    output_size: p.config.output_size,
    vertex_count: p.lastMetrics.vertices || 0, triangle_count: p.lastMetrics.triangles || 0, mesh_count: p.lastMetrics.meshes || 0,
    steps_executed: p.actions.length, expected_steps: p.expectedSteps,
    duplicate_steps_ignored: p.tally.duplicateCount(), step_ids: p.tally.ids(),
    actions: p.actions, error: p.workerError || null
  };
}

export async function executeLiveAgenticBlenderSession(options: BlenderSessionOptions): Promise<Record<string, unknown>> {
  const {
    baseGlbPath, intermediateDir, stagingDir, jobId, spec,
    profile = 'production_pbr', prompt = '', requestedComputeMode = 'auto',
    requestedGpuBackend = null, onAction = () => null, durableRefinementRequired = true
  } = options;
  const circuit = globalCircuitRegistry.getOrCreate('yamanaka-dcc-mcp-blender', 3, 60);
  const pinnedBackend = normalizeGpuBackend(requestedGpuBackend || options.preferredBackend);
  const compute = resolveStageCompute(requestedComputeMode, pinnedBackend ? { preferredBackend: pinnedBackend } : {});
  if (!circuit.allowRequest()) {
    return { success: false, mode: 'circuit_open', refinement_backend: 'deterministic_only', actions: [], steps_executed: 0, error: 'Circuit breaker for dcc-mcp-blender is OPEN' };
  }
  if (!fs.existsSync(baseGlbPath)) {
    circuit.recordFailure();
    return { success: false, mode: 'missing_base_glb', refinement_backend: 'deterministic_only', actions: [], steps_executed: 0, error: `Base GLB missing at ${baseGlbPath}` };
  }
  const blenderBin = findInstalledBlenderBinary();
  if (!blenderBin && !durableRefinementRequired) {
    return { success: false, mode: 'blender_missing', refinement_backend: 'deterministic_only', actions: [], steps_executed: 0, error: 'No Blender executable found on this host' };
  }
  if (!blenderBin) {
    circuit.recordFailure();
    return { success: false, mode: 'blender_missing', refinement_backend: 'deterministic_only', actions: [], steps_executed: 0, error: 'No Blender executable found on this host' };
  }

  fs.mkdirSync(intermediateDir, { recursive: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  const config = buildWorkerConfig({
    baseGlbPath, intermediateDir, stagingDir, spec, prompt, requestedComputeMode,
    requestedGpuBackend: pinnedBackend, patches: options.patches, inspection: options.inspection,
    outputSize: options.outputSize, cyclesSamples: options.cyclesSamples,
    textureResolution: options.textureResolution,
    metaballs: options.metaballs, mirrorX: options.mirrorX, enablePbr: options.enablePbr
  });
  const configPath = path.join(intermediateDir, 'blender_job_config.json');
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  if (!fs.existsSync(config.live_glb_path)) fs.copyFileSync(baseGlbPath, config.live_glb_path);

  const blenderStatus = getBlenderStatus();
  const dccStatus = getDccMcpStatus();
  const context = {
    jobId, compute, blenderVersion: blenderStatus.version, dccVersion: dccStatus.version,
    liveGlbPath: config.live_glb_path, livePngPath: config.live_preview_path
  };
  const actions: WrappedBlenderAction[] = [];
  const workerState: {
    ready: WorkerTelemetryPayload | null;
    failure: WorkerTelemetryPayload | null;
    complete: WorkerTelemetryPayload | null;
  } = { ready: null, failure: null, complete: null };
  const tally = createStepTally();

  const live = getLiveBlenderStatus();
  const useLiveGui = live.running && live.mode === 'live_gui';
  const handleWorkerLine = (payload: WorkerTelemetryPayload) => {
    if (!payload || typeof payload !== 'object') return;
    if (payload.event === 'worker_ready') { workerState.ready = payload; return; }
    if (payload.event === 'worker_failed') { workerState.failure = payload; return; }
    if (payload.event === 'worker_complete') { workerState.complete = payload; return; }
    if (payload.event !== 'step') return;
    if (!tally.claim(payload)) return;
    const action = wrapAction(payload, context);
    actions.push(action);
    try { onAction(action); } catch { /* intentional best-effort fallback */ }
  };
  const result: { code: number; error?: string | null; stderr?: string } = useLiveGui
    ? await dispatchToLiveSession(config, handleWorkerLine)
    : await streamBlenderWorker({ blenderBin, configPath, onLine: handleWorkerLine });
  const workerReady = workerState.ready;
  const workerComplete = workerState.complete;
  const workerError = workerState.failure?.error
    || result.error
    || (result.code !== 0 ? `Blender exited with code ${result.code}: ${String(result.stderr || '').split('\n').filter(Boolean).slice(-3).join(' | ')}` : null);
  const expectedSteps = resolveExpectedSteps(workerReady, workerComplete, actions);
  const workerCompleted = !workerError && fs.existsSync(config.final_glb_path) && fs.existsSync(config.preview_png_path) && actions.length === expectedSteps;
  const degradedToDeterministic = !workerCompleted && !workerReady && !durableRefinementRequired;
  const success = workerCompleted || degradedToDeterministic;
  if (success) circuit.recordSuccess(); else circuit.recordFailure();

  const lastMetrics: Record<string, unknown> = actions.length > 0 ? actions[actions.length - 1].parameters : {};
  if (tally.size() !== actions.length) {
    throw new Error(`Live Blender session double-counted steps: ${actions.length} actions for ${tally.size()} unique step_ids`);
  }
  const currentError = typeof lastMetrics.error === 'string' ? lastMetrics.error : null;
  const computeTruth = resolveComputeTruth({
    requestedGpu: Boolean(lastMetrics.requested_gpu) || compute.effectiveMode === 'gpu',
    requestedBackend: lastMetrics.requested_gpu_backend || config.requested_gpu_backend || (compute.effectiveMode === 'gpu' ? compute.backend : null),
    workerDevice: lastMetrics.device || (lastMetrics.compute_device !== undefined ? lastMetrics.compute_device : null),
    workerGpuUnavailable: Boolean(lastMetrics.gpu_unavailable),
    workerFallbackReason: lastMetrics.gpu_fallback_reason || (lastMetrics.compute_device === undefined ? compute.fallbackReason : null),
    workerError: currentError || workerError
  });
  return _formatSessionResult({
    success, useLiveGui, workerCompleted, workerReady, blenderStatus, dccStatus,
    compute, profile, config, lastMetrics, computeTruth, expectedSteps, tally, actions, workerError
  });
}

export { redactCredentials, liveWorkerLogPath, excerptWorkerLog };
