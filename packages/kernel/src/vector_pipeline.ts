/**
 * src/vector_pipeline.ts — Semantic Embedding & Cross-Encoder Reranking Pipeline.
 *
 * Uses `@huggingface/transformers` and its native Hugging Face model loading and caching:
 *   - Embedder: onnx-community/granite-embedding-97m-multilingual-r2-ONNX (384-dim CLS, L2-norm)
 *   - Reranker: Xenova/ms-marco-MiniLM-L-6-v2 (Cross-Encoder logits -> sigmoid score)
 */

import { embedThreadCount } from './embed_threads.js';
import {
  isSemanticSearchEnabled, resolveHfCacheOverride as _resolveHfCacheOverride,
  resolveStandardHfHubCacheDir as _resolveStandardHfHubCacheDir, resolveBundledModelsDir as _resolveBundledModelsDir,
  resolveDefaultPackageCacheDir, resolveCacheSearchDirs, configureHfEnv,
  resolveCachedRepoLocation as _resolveCachedRepoLocation
} from './hf_cache_resolver.js';
import { normalizeForEmbedding, hashNormalizedText, makeEmbedCacheKey, planEmbedBatches } from './embed_batching.js';
import { importHostNodePackage, resolveHostNodePackageOptional } from './host_module_loader.js';
import { swallow } from './swallowed_error.js';

export const SEMANTIC_SEARCH_ENV = 'KONOHA_SEMANTIC_SEARCH';
export const EMBED_MODEL_REPO = 'onnx-community/granite-embedding-97m-multilingual-r2-ONNX';
export const RERANK_MODEL_REPO = 'Xenova/ms-marco-MiniLM-L-6-v2';
export const EMBED_DIM = 384;
// One sequence per ONNX call wins once padding is real (measured 817ms vs 866ms@4, 941ms@16).
export const DEFAULT_EMBED_BATCH_SIZE = 1;
export const DEFAULT_RERANK_BATCH_SIZE = 16;
export const DEFAULT_EMBED_MAX_LENGTH = 512;
export const DEFAULT_RERANK_MAX_LENGTH = 512;
export const DEFAULT_EMBED_CHUNK_TIMEOUT_MS = 30_000;
export const _MAX_EMBED_CACHE = 2048;
export const _EMBED_CACHE = new Map<string, Float32Array>();
const _RERANK_CACHE = new Map<string, number>();
const _SESSION_QUEUES = new Map<string, Promise<unknown>>();

interface HfOnnxBackendLike { getSupportedDevices?: () => unknown | Promise<unknown>; }
interface HfEnvLike {
  cacheDir: string | null | undefined;
  allowRemoteModels: boolean;
  allowLocalModels?: boolean;
  backends?: { onnx?: HfOnnxBackendLike; [key: string]: unknown };
  [key: string]: unknown;
}
interface DisposableTensor {
  dispose?: () => Promise<void> | void;
  slice?: (a: unknown, b: number) => DisposableTensor;
  normalize?: (p: number, dim: number) => { data?: ArrayLike<number>; dims?: number[]; dispose?: () => void };
  data?: ArrayLike<number>; dims?: number[];
}
interface ModelSession {
  tokenizer: (input: string[], opts: Record<string, unknown>) => Record<string, unknown>;
  model: ((inputs: Record<string, unknown>) => Promise<{ last_hidden_state?: DisposableTensor; logits?: DisposableTensor } & Record<string, unknown>>) & { dispose?: () => Promise<void> | void };
  repo: string; cacheDir: string | null | undefined; resolvedCacheDir: string | null | undefined; cacheLayout: string; offline: boolean;
}
interface TransformersModuleLike {
  env: HfEnvLike;
  AutoTokenizer?: { from_pretrained: (target: string, opts: Record<string, unknown>) => Promise<ModelSession['tokenizer']> };
  [key: string]: unknown;
}
export interface EmbedBatchOptions {
  modelRepo?: string; maxLength?: number; batchSize?: number; paceMs?: number;
  onChunkDone?: (done: number, total: number) => void; deadlineMs?: number; chunkTimeoutMs?: number;
}
export interface RerankOptions { topK?: number; batchSize?: number; maxLength?: number; }
export interface RerankDocInput {
  chunk_text?: string; content?: string; matched_chunk?: string; text?: string; snippet?: string;
  relative_path?: string; file_path?: string; symbol_name?: string; qualified_name?: string;
  start_line?: number | null; end_line?: number | null; [key: string]: unknown;
}
export interface EmbedMiss { cacheKey: string; norm: string; indices: number[]; }
export type PipelineKind = 'embed' | 'rerank';
export interface ExecutionProviderFallback { pipeline: PipelineKind; device: string; stage: 'init' | 'inference'; error: string; }
export interface PipelineExecutionProviderState { selected: string | null; attempted: string[]; fallbackReasons: ExecutionProviderFallback[]; }
/**
 * Runtime ONNX execution-provider diagnostics across pipelines.
 * `selected` holds the shared provider when both pipelines agree (or one is active),
 * `'mixed'` when `embed` and `rerank` use different providers, and `null` when idle.
 */
export interface ExecutionProviderStatus {
  selected: string | null; supportedDevices: string[] | null;
  attempted: string[]; fallbackReasons: ExecutionProviderFallback[];
  embed: PipelineExecutionProviderState; rerank: PipelineExecutionProviderState;
}

function _createEmptyPipelineEpState(): PipelineExecutionProviderState {
  return { selected: null, attempted: [], fallbackReasons: [] };
}

let _tfModulePromise: Promise<TransformersModuleLike> | null = null;
let _defaultCacheDir: string | null | undefined;
let _defaultAllowRemote: boolean | undefined;
let _embedPipelinePromise: Promise<ModelSession | null> | null = null;
let _rerankPipelinePromise: Promise<ModelSession | null> | null = null;
let _embedLoaded = false;
let _rerankLoaded = false;
let _moduleLoadError: string | null = null;
let _supportedDevices: string[] | null = null;
const _pipelineEpState: Record<PipelineKind, PipelineExecutionProviderState> = {
  embed: _createEmptyPipelineEpState(),
  rerank: _createEmptyPipelineEpState()
};
let _fallbackSeq = 0;
const _fallbackSeqMap = new WeakMap<ExecutionProviderFallback, number>();

export class EmbeddingRuntimeUnavailableError extends Error {
  readonly code = 'EMBEDDING_RUNTIME_UNAVAILABLE';
  override cause?: unknown;
  constructor(message: string, cause: unknown = null) {
    super(message);
    this.name = 'EmbeddingRuntimeUnavailableError';
    if (cause) this.cause = cause;
  }
}

export class EmbedBudgetExceededError extends Error {
  readonly code = 'EMBED_BUDGET_EXCEEDED';
  constructor(message = 'Embedding time budget exceeded') {
    super(message);
    this.name = 'EmbedBudgetExceededError';
  }
}

export const getBundledModelsDir = (): string | null => _resolveBundledModelsDir();
const _resolveDefaultPackageCacheDir = (): string | null => resolveDefaultPackageCacheDir(_defaultCacheDir ?? null);
const _resolveCacheSearchDirs = (): string[] => resolveCacheSearchDirs(_defaultCacheDir ?? null);
const _configureHfEnv = (hfEnv: HfEnvLike) =>
  configureHfEnv(hfEnv as Record<string, string | boolean>, _defaultCacheDir ?? null, false);

async function _loadTransformersModule(): Promise<{ mod: TransformersModuleLike; offline: boolean; cacheDir: string | null | undefined }> {
  if (!_tfModulePromise) {
    _tfModulePromise = importHostNodePackage<TransformersModuleLike>('@huggingface/transformers')
      .then((mod) => {
        if (_defaultCacheDir === undefined) {
          _defaultCacheDir = mod.env.cacheDir;
          _defaultAllowRemote = mod.env.allowRemoteModels;
        }
        return mod;
      })
      .catch((err: unknown) => {
        _tfModulePromise = null;
        const errCode = (err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '');
        const errMsg = err instanceof Error ? err.message : String(err || '');
        const winHint = (process.platform === 'win32'
          && /ERR_DLOPEN_FAILED|specified module could not be found/i.test(`${errCode} ${errMsg}`))
          ? ' (On Windows, install Microsoft Visual C++ 2015-2022 Redistributable x64: https://aka.ms/vs/17/release/vc_redist.x64.exe)'
          : '';
        const msg = `Failed to load @huggingface/transformers runtime: ${errMsg}${winHint}`;
        _moduleLoadError = msg;
        throw new EmbeddingRuntimeUnavailableError(msg, err);
      });
  }
  const mod = await _tfModulePromise;
  const cfg = _configureHfEnv(mod.env);
  return { mod, ...cfg };
}

function _runSerialized<T>(lockKey: string, taskFn: () => Promise<T>): Promise<T> {
  const prev = _SESSION_QUEUES.get(lockKey) || Promise.resolve();
  const next = prev.then(taskFn, taskFn);
  const cleanup = next.then(
    () => { if (_SESSION_QUEUES.get(lockKey) === cleanup) _SESSION_QUEUES.delete(lockKey); },
    () => { if (_SESSION_QUEUES.get(lockKey) === cleanup) _SESSION_QUEUES.delete(lockKey); }
  );
  _SESSION_QUEUES.set(lockKey, cleanup);
  return next;
}

function _clearPipelineSlot(kind: PipelineKind): void {
  if (kind === 'embed') {
    _embedPipelinePromise = null;
    _embedLoaded = false;
  } else {
    _rerankPipelinePromise = null;
    _rerankLoaded = false;
  }
  _pipelineEpState[kind].selected = null;
}

function _recordPipelineFallback(kind: PipelineKind, device: string, stage: 'init' | 'inference', err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err || '');
  const entry: ExecutionProviderFallback = { pipeline: kind, device, stage, error: msg };
  _fallbackSeqMap.set(entry, ++_fallbackSeq);
  _pipelineEpState[kind].fallbackReasons.push(entry);
}

function _clonePipelineEpState(kind: PipelineKind): PipelineExecutionProviderState {
  const s = _pipelineEpState[kind];
  return { selected: s.selected, attempted: [...s.attempted], fallbackReasons: s.fallbackReasons.map((e) => ({ ...e })) };
}

function _buildExecutionProviderStatus(): ExecutionProviderStatus {
  const embed = _clonePipelineEpState('embed');
  const rerank = _clonePipelineEpState('rerank');
  const es = embed.selected;
  const rs = rerank.selected;
  const selected = es === rs ? es : (es && rs ? 'mixed' : (es ?? rs));
  const attempted = Array.from(new Set([...embed.attempted, ...rerank.attempted]));
  const combined = [..._pipelineEpState.embed.fallbackReasons, ..._pipelineEpState.rerank.fallbackReasons]
    .sort((a, b) => (_fallbackSeqMap.get(a) ?? 0) - (_fallbackSeqMap.get(b) ?? 0));
  return {
    selected, supportedDevices: _supportedDevices ? [..._supportedDevices] : null,
    attempted, fallbackReasons: combined.map((e) => ({ ...e })), embed, rerank
  };
}

async function _disposePipeline(resolved: ModelSession | null | undefined): Promise<void> {
  if (!resolved || !resolved.model || typeof resolved.model.dispose !== 'function') return;
  try { await resolved.model.dispose(); } catch (err) { swallow(err, 'vector_pipeline#disposePipeline'); }
}

async function _discoverSupportedDevices(mod: TransformersModuleLike): Promise<string[]> {
  let rawDevices: unknown;
  try {
    rawDevices = await Promise.resolve(mod.env?.backends?.onnx?.getSupportedDevices?.());
  } catch (err) {
    swallow(err, 'vector_pipeline#getSupportedDevices');
    return ['cpu'];
  }
  if (!Array.isArray(rawDevices)) return ['cpu'];
  const cleaned: string[] = [];
  for (const item of rawDevices) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed && !cleaned.includes(trimmed)) cleaned.push(trimmed);
  }
  return cleaned.length > 0 ? cleaned : ['cpu'];
}

function _buildExecutionProviderCandidates(supportedDevices: readonly string[], cachedDevice: string | null): string[] {
  const skipDml = Boolean(process.env.CI);
  const base: string[] = [];
  for (const raw of supportedDevices) {
    const trimmed = raw.trim();
    const lower = trimmed.toLowerCase();
    if (!trimmed || lower === 'cpu' || lower === 'auto' || lower === 'gpu') continue;
    if (skipDml && lower === 'dml') continue;
    if (!base.includes(trimmed)) base.push(trimmed);
  }
  base.push('cpu');
  if (cachedDevice && cachedDevice.trim()) {
    const cached = cachedDevice.trim();
    if (skipDml && cached.toLowerCase() === 'dml') {
      return base;
    }
    return [cached, ...base.filter((c) => c !== cached)];
  }
  return base;
}

async function _probeInitializedModel(
  kind: 'embed' | 'rerank',
  tokenizer: ModelSession['tokenizer'],
  model: ModelSession['model']
): Promise<void> {
  let probeInputs: Record<string, unknown> | null = null;
  let probeOut: Record<string, unknown> | null = null;
  try {
    if (kind === 'embed') {
      probeInputs = tokenizer(['konoha provider probe'], {
        padding: true,
        truncation: true,
        max_length: DEFAULT_EMBED_MAX_LENGTH
      });
      probeOut = await model(probeInputs);
      const hidden = probeOut && (probeOut.last_hidden_state as DisposableTensor | undefined);
      if (!hidden || typeof hidden.slice !== 'function') {
        throw new EmbeddingRuntimeUnavailableError('Unexpected ONNX output tensor during embed provider probe.');
      }
    } else {
      probeInputs = tokenizer(['konoha'], {
        text_pair: ['probe'],
        padding: true,
        truncation: true,
        max_length: DEFAULT_RERANK_MAX_LENGTH
      });
      probeOut = await model(probeInputs);
      const logitTensor = probeOut && (probeOut.logits as DisposableTensor | undefined);
      if (!logitTensor || !logitTensor.data) {
        throw new EmbeddingRuntimeUnavailableError('Unexpected ONNX output tensor during rerank provider probe.');
      }
    }
  } finally {
    _disposeTensorMap(probeOut);
    _disposeTensorMap(probeInputs);
  }
}

const MAX_NON_CPU_PROBE_MS = 500;

async function _probeCandidateWithBudget(kind: PipelineKind, candidate: string, tokenizer: ModelSession['tokenizer'], model: ModelSession['model']): Promise<void> {
  const probeStart = Date.now();
  await _probeInitializedModel(kind, tokenizer, model);
  const probeMs = Date.now() - probeStart;
  if (candidate.toLowerCase() !== 'cpu' && probeMs > MAX_NON_CPU_PROBE_MS) {
    throw new EmbeddingRuntimeUnavailableError(`Provider '${candidate}' probe took ${probeMs}ms (>${MAX_NON_CPU_PROBE_MS}ms); falling back to CPU`);
  }
}

async function _disposeModelSafely(model: ModelSession['model'] | null): Promise<void> {
  if (!model || typeof model.dispose !== 'function') return;
  try { await model.dispose(); } catch (disposeErr) { swallow(disposeErr, 'vector_pipeline#disposeFailedProbeModel'); }
}

async function _initModelPair(kind: PipelineKind, repo: string, modelKey: string): Promise<ModelSession> {
  const siblingKind: PipelineKind = kind === 'embed' ? 'rerank' : 'embed';
  const epState = _pipelineEpState[kind];
  const hintDevice = epState.selected ?? _pipelineEpState[siblingKind].selected;
  epState.selected = null;
  epState.attempted = [];
  epState.fallbackReasons = [];

  const { mod } = await _loadTransformersModule();
  const AutoTokenizer = mod.AutoTokenizer;
  const ModelClass = mod[modelKey] as { from_pretrained?: (t: string, o: Record<string, unknown>) => Promise<ModelSession['model']> } | undefined;
  if (!AutoTokenizer || !ModelClass || typeof ModelClass.from_pretrained !== 'function') {
    throw new EmbeddingRuntimeUnavailableError(`@huggingface/transformers is missing AutoTokenizer or ${modelKey}.`);
  }
  const searchDirs = _resolveCacheSearchDirs();
  const resolved = _resolveCachedRepoLocation(searchDirs, repo);
  if (!resolved) {
    const searched = searchDirs.length > 0 ? searchDirs.join(', ') : '(none)';
    throw new EmbeddingRuntimeUnavailableError(
      `Bundled ONNX ${kind} model '${repo}' is missing or incomplete in local assets (searched: ${searched}). `
      + `Reinstall Konoha or run 'konoha doctor' to restore bundled models; remote Hugging Face downloads are disabled.`
    );
  }
  mod.env.allowLocalModels = true;
  mod.env.allowRemoteModels = false;
  if (resolved.cacheDir) mod.env.cacheDir = resolved.cacheDir;
  const tokenizer = await AutoTokenizer.from_pretrained(resolved.modelRef, { local_files_only: true });

  if (_supportedDevices === null) {
    _supportedDevices = await _discoverSupportedDevices(mod);
  }
  const candidates = _buildExecutionProviderCandidates(_supportedDevices, hintDevice);
  let lastErr: unknown = null;
  for (const candidate of candidates) {
    if (!epState.attempted.includes(candidate)) epState.attempted.push(candidate);
    let model: ModelSession['model'] | null = null;
    try {
      model = await ModelClass.from_pretrained(resolved.modelRef, {
        device: candidate,
        dtype: 'q8',
        local_files_only: true,
        session_options: {
          intraOpNumThreads: embedThreadCount(),
          interOpNumThreads: 1,
          extra: { session: { intra_op: { allow_spinning: '0' } } }
        }
      });
    } catch (err) {
      lastErr = err;
      _recordPipelineFallback(kind, candidate, 'init', err);
      continue;
    }

    try {
      await _probeCandidateWithBudget(kind, candidate, tokenizer, model);
    } catch (err) {
      lastErr = err;
      _recordPipelineFallback(kind, candidate, 'inference', err);
      await _disposeModelSafely(model);
      continue;
    }

    epState.selected = candidate;
    if (kind === 'embed') _embedLoaded = true;
    else _rerankLoaded = true;
    return { tokenizer, model, repo, cacheDir: resolved.cacheDir, resolvedCacheDir: resolved.cacheDir, cacheLayout: resolved.layout, offline: true };
  }

  const errMsg = lastErr instanceof Error ? lastErr.message : String(lastErr || 'all execution providers failed');
  if (lastErr instanceof EmbeddingRuntimeUnavailableError) throw lastErr;
  throw new EmbeddingRuntimeUnavailableError(`Failed to initialize ${kind} model '${repo}' on any ONNX execution provider: ${errMsg}`, lastErr);
}

function _getOrInitPipeline(
  kind: PipelineKind,
  repo: string,
  modelKey: string,
  currentPromise: Promise<ModelSession | null> | null,
  setPromise: (p: Promise<ModelSession | null> | null) => void
): Promise<ModelSession | null> {
  if (!isSemanticSearchEnabled()) return Promise.resolve(null);
  const resolvedNow = _resolveCachedRepoLocation(_resolveCacheSearchDirs(), repo);
  const desiredCache = resolvedNow?.cacheDir ?? _resolveHfCacheOverride() ?? _resolveBundledModelsDir() ?? _defaultCacheDir;

  if (currentPromise) {
    return currentPromise.then((existing) => {
      if (existing && existing.cacheLayout === 'test') return existing;
      const sameCache = desiredCache === undefined || (existing && existing.cacheDir === desiredCache);
      if (existing && sameCache && existing.offline === true) return existing;
      _clearPipelineSlot(kind);
      return _disposePipeline(existing).then(() => getOrReset());
    });
  }

  function getOrReset(): Promise<ModelSession | null> {
    const fresh = _runSerialized(`init:${kind}`, () => _initModelPair(kind, repo, modelKey)).catch((err: unknown) => {
      _clearPipelineSlot(kind);
      if (err instanceof EmbeddingRuntimeUnavailableError) throw err;
      const msg = err instanceof Error ? err.message : String(err || '');
      throw new EmbeddingRuntimeUnavailableError(`Failed to load ${kind} model '${repo}': ${msg}`, err);
    });
    setPromise(fresh);
    return fresh;
  }

  return getOrReset();
}

export function getEmbedPipeline(): Promise<ModelSession | null> {
  return _getOrInitPipeline('embed', EMBED_MODEL_REPO, 'AutoModel', _embedPipelinePromise, (p) => { _embedPipelinePromise = p; });
}

export function getRerankPipeline(): Promise<ModelSession | null> {
  return _getOrInitPipeline('rerank', RERANK_MODEL_REPO, 'AutoModelForSequenceClassification', _rerankPipelinePromise, (p) => { _rerankPipelinePromise = p; });
}

/**
 * Returns semantic runtime availability, cache diagnostics, and per-pipeline
 * ONNX execution-provider telemetry (`executionProvider.embed`,
 * `executionProvider.rerank`, plus compatibility `executionProvider.selected`
 * which reports `'mixed'` when active pipelines use different providers).
 */
export function getRuntimeStatus(): Record<string, unknown> {
  const enabled = isSemanticSearchEnabled();
  const offline = true;
  const searchDirs = _resolveCacheSearchDirs();
  const embedLocation = _resolveCachedRepoLocation(searchDirs, EMBED_MODEL_REPO);
  const rerankLocation = _resolveCachedRepoLocation(searchDirs, RERANK_MODEL_REPO);
  const cacheDir = _resolveHfCacheOverride()
    || (embedLocation && embedLocation.cacheDir)
    || _resolveBundledModelsDir()
    || _resolveDefaultPackageCacheDir()
    || _resolveStandardHfHubCacheDir()
    || null;
  const packageAvailable = Boolean(resolveHostNodePackageOptional('@huggingface/transformers'));
  const embedCached = _embedLoaded || Boolean(embedLocation);
  const rerankCached = _rerankLoaded || Boolean(rerankLocation);
  const missingLocalEmbed = !embedCached;
  let reason = 'ready (local bundled ONNX)';
  if (!enabled) reason = `${SEMANTIC_SEARCH_ENV}=0`;
  else if (!packageAvailable) reason = '@huggingface/transformers package unavailable';
  else if (_moduleLoadError) reason = _moduleLoadError;
  else if (missingLocalEmbed) reason = 'offline without local bundled ONNX models';
  else if (!rerankCached) reason = 'offline without local bundled ONNX reranker';
  const available = enabled && packageAvailable && !_moduleLoadError && !missingLocalEmbed;
  const semanticStatus = !enabled ? 'disabled' : (available ? 'available' : 'degraded');
  return {
    enabled, available, semanticStatus, backend: '@huggingface/transformers', offline, cacheDir,
    embedModel: { repo: EMBED_MODEL_REPO, loaded: _embedLoaded, cached: embedCached, cacheLayout: embedLocation ? embedLocation.layout : null },
    rerankModel: { repo: RERANK_MODEL_REPO, loaded: _rerankLoaded, cached: rerankCached, cacheLayout: rerankLocation ? rerankLocation.layout : null },
    executionProvider: _buildExecutionProviderStatus(),
    reason
  };
}

export function isSemanticCapable(): boolean { return Boolean(getRuntimeStatus().available); }

function _lruGet<V>(cache: Map<string, V>, cacheKey: string): V | null {
  if (!cache.has(cacheKey)) return null;
  const val = cache.get(cacheKey)!;
  cache.delete(cacheKey);
  cache.set(cacheKey, val);
  return val;
}

function _lruSet<V>(cache: Map<string, V>, cacheKey: string, value: V, limit = _MAX_EMBED_CACHE): void {
  if (cache.has(cacheKey)) {
    cache.delete(cacheKey);
  } else if (cache.size >= limit) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(cacheKey, value);
}

function _disposeTensor(tensor: unknown): void {
  if (tensor && typeof (tensor as DisposableTensor).dispose === 'function') {
    try { (tensor as DisposableTensor).dispose!(); } catch (err) { swallow(err, 'vector_pipeline#disposeTensor'); }
  }
}

function _disposeTensorMap(mapObj: unknown): void {
  if (!mapObj || typeof mapObj !== 'object') return;
  for (const val of Object.values(mapObj)) _disposeTensor(val);
}

function _l2Normalize(slice: ArrayLike<number>): Float32Array {
  let normSq = 0;
  for (let i = 0; i < slice.length; i++) normSq += slice[i] * slice[i];
  const out = new Float32Array(slice.length);
  if (normSq > 0) {
    const inv = 1 / Math.sqrt(normSq);
    for (let i = 0; i < slice.length; i++) out[i] = slice[i] * inv;
  }
  return out;
}

function _collectEmbedMisses(texts: readonly unknown[], modelRepo: string, results: Float32Array[]): EmbedMiss[] {
  const misses: EmbedMiss[] = [];
  const missByKey = new Map<string, EmbedMiss>();
  for (let i = 0; i < texts.length; i++) {
    const norm = normalizeForEmbedding(texts[i]);
    const cacheKey = makeEmbedCacheKey(hashNormalizedText(norm), modelRepo);
    const cached = _lruGet(_EMBED_CACHE, cacheKey);
    if (cached) {
      results[i] = new Float32Array(cached);
    } else if (missByKey.has(cacheKey)) {
      missByKey.get(cacheKey)!.indices.push(i);
    } else {
      const entry: EmbedMiss = { cacheKey, norm, indices: [i] };
      missByKey.set(cacheKey, entry);
      misses.push(entry);
    }
  }
  return misses;
}

function _storeEmbedChunkResults(chunk: readonly EmbedMiss[], raw: Float32Array | ArrayLike<number>, dim: number, results: Float32Array[]): void {
  const viewSource = raw instanceof Float32Array ? raw : Float32Array.from(raw);
  for (let b = 0; b < chunk.length; b++) {
    const offset = b * dim;
    const vec = _l2Normalize(viewSource.subarray(offset, offset + dim));
    _lruSet(_EMBED_CACHE, chunk[b].cacheKey, new Float32Array(vec));
    for (const targetIdx of chunk[b].indices) results[targetIdx] = new Float32Array(vec);
  }
}

function _resolveChunkTimeoutMs(optTimeout?: number): number {
  if (optTimeout !== undefined) {
    return Number.isFinite(optTimeout) && optTimeout >= 0 ? optTimeout : DEFAULT_EMBED_CHUNK_TIMEOUT_MS;
  }
  const envRaw = process.env.KONOHA_EMBED_CHUNK_TIMEOUT_MS;
  if (envRaw !== undefined && envRaw.trim() !== '') {
    const parsed = Number(envRaw);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return DEFAULT_EMBED_CHUNK_TIMEOUT_MS;
}

function _awaitWithTimeout<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => Error): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      promise.catch((err) => { swallow(err, 'vector_pipeline:late_timeout_rejection'); });
      reject(onTimeout());
    }, timeoutMs);
    promise.then(
      (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } },
      (err) => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } }
    );
  });
}

async function _runEmbedBatchChunk(
  pipeline: ModelSession, batchInputs: string[], maxLength: number,
  chunk: readonly EmbedMiss[], results: Float32Array[], chunkTimeoutMs: number
): Promise<void> {
  return _runSerialized('embed', async () => {
    const inputs = pipeline.tokenizer(batchInputs, { padding: true, truncation: true, max_length: maxLength });
    let out: Record<string, unknown> | null = null;
    let cls: DisposableTensor | null = null;
    let clsNorm: { data?: ArrayLike<number>; dims?: number[]; dispose?: () => void } | null = null;
    let timedOut = false;
    let modelPromise: Promise<{ last_hidden_state?: DisposableTensor; logits?: DisposableTensor } & Record<string, unknown>> | null = null;
    try {
      modelPromise = pipeline.model(inputs);
      out = await _awaitWithTimeout(modelPromise, chunkTimeoutMs, () => {
        timedOut = true;
        _clearPipelineSlot('embed');
        return new EmbeddingRuntimeUnavailableError(`ONNX embed inference timed out after ${chunkTimeoutMs}ms`);
      });
      const hidden = out && (out.last_hidden_state as DisposableTensor | undefined);
      if (!hidden || typeof hidden.slice !== 'function') {
        throw new EmbeddingRuntimeUnavailableError('Unexpected ONNX output tensor from Granite embedder.');
      }
      cls = hidden.slice(null, 0);
      clsNorm = cls.normalize ? cls.normalize(2, -1) : cls;
      const { data, dims } = clsNorm;
      if (!data || !Array.isArray(dims) || dims.length < 1) {
        throw new EmbeddingRuntimeUnavailableError('Unexpected pooled tensor dims from Granite embedder.');
      }
      _storeEmbedChunkResults(chunk, data, dims[dims.length - 1], results);
    } finally {
      _disposeTensor(clsNorm);
      _disposeTensor(cls);
      _disposeTensorMap(out);
      if (timedOut && modelPromise) {
        modelPromise.then(
          (lateOut) => { _disposeTensorMap(lateOut); _disposeTensorMap(inputs); return _disposePipeline(pipeline); },
          () => { _disposeTensorMap(inputs); return _disposePipeline(pipeline); }
        );
      } else {
        _disposeTensorMap(inputs);
      }
    }
  });
}

function _sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function embedBatch(texts: readonly unknown[], options: EmbedBatchOptions = {}): Promise<Float32Array[]> {
  if (!Array.isArray(texts)) throw new TypeError('embedBatch requires an array of strings');
  if (texts.length === 0) return [];
  if (!isSemanticSearchEnabled()) {
    throw new EmbeddingRuntimeUnavailableError(`Semantic embedding requested while ${SEMANTIC_SEARCH_ENV} is disabled.`);
  }
  const modelRepo = options.modelRepo || EMBED_MODEL_REPO;
  const maxLength = Math.max(16, Number(options.maxLength) || DEFAULT_EMBED_MAX_LENGTH);
  const batchSize = Math.max(1, Number(options.batchSize) || DEFAULT_EMBED_BATCH_SIZE);
  const paceMs = Math.max(0, Number(options.paceMs ?? process.env.KONOHA_EMBED_PACE_MS) || 0);
  const deadlineMs = Number(options.deadlineMs) > 0 ? Number(options.deadlineMs) : 0;
  const chunkTimeoutMs = _resolveChunkTimeoutMs(options.chunkTimeoutMs);
  const results: Float32Array[] = Array.from({ length: texts.length }, () => new Float32Array(0));
  const misses = _collectEmbedMisses(texts, modelRepo, results);
  if (misses.length === 0) return results;

  const pipeline = await getEmbedPipeline();
  if (!pipeline) {
    throw new EmbeddingRuntimeUnavailableError(`Semantic embedding requested while ${SEMANTIC_SEARCH_ENV} is disabled.`);
  }
  const preCharCap = maxLength * 16;
  // Sort misses by length when batchSize > 1 to reduce padding compute; reordered transparently via indices.
  const ordered = batchSize > 1
    ? misses.slice().sort((a, b) => Math.min(a.norm.length, preCharCap) - Math.min(b.norm.length, preCharCap))
    : misses;

  const batches = planEmbedBatches(ordered, batchSize, maxLength);
  let completedMisses = 0;
  const totalMisses = ordered.length;
  for (let i = 0; i < batches.length; i++) {
    if (deadlineMs > 0 && Date.now() >= deadlineMs) {
      throw new EmbedBudgetExceededError(`Embedding time budget reached after ${completedMisses}/${totalMisses} chunks`);
    }
    const chunk = batches[i];
    const batchInputs = chunk.map((m) => (m.norm.length > preCharCap ? m.norm.slice(0, preCharCap) : m.norm));
    const effectiveTimeout = deadlineMs > 0
      ? (chunkTimeoutMs > 0 ? Math.min(chunkTimeoutMs, Math.max(250, deadlineMs - Date.now())) : Math.max(250, deadlineMs - Date.now()))
      : chunkTimeoutMs;
    try {
      await _runEmbedBatchChunk(pipeline, batchInputs, maxLength, chunk, results, effectiveTimeout);
    } catch (err) {
      if (deadlineMs > 0 && Date.now() >= deadlineMs && !(err instanceof EmbedBudgetExceededError)) {
        throw new EmbedBudgetExceededError(`Embedding time budget reached after ${completedMisses}/${totalMisses} chunks`);
      }
      throw err;
    }
    completedMisses += chunk.length;
    if (typeof options.onChunkDone === 'function') {
      try { options.onChunkDone(completedMisses, totalMisses); } catch (err) { swallow(err, 'vector_pipeline#onChunkDone'); }
    }
    if (paceMs > 0 && i + 1 < batches.length) await _sleep(paceMs * chunk.length);
  }
  return results;
}

export async function embedText(text: unknown, options: EmbedBatchOptions = {}): Promise<Float32Array> {
  const vecs = await embedBatch([text], options);
  return vecs[0];
}

export function cosineSimilarity(vecA: ArrayLike<number> | null | undefined, vecB: ArrayLike<number> | null | undefined): number {
  if (!vecA || !vecB || vecA.length === 0 || vecA.length !== vecB.length) return 0;
  let dot = 0; let normA = 0; let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = vecA[i]; const b = vecB[i];
    dot += a * b; normA += a * a; normB += b * b;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export function formatCodeForRerank(doc: string | RerankDocInput | null | undefined): string {
  if (typeof doc === 'string') return doc;
  if (!doc || typeof doc !== 'object') return String(doc || '');
  const body = doc.chunk_text || doc.content || doc.matched_chunk || doc.text || doc.snippet || '';
  const relPath = doc.relative_path || doc.file_path || '';
  const symbolName = doc.symbol_name || doc.qualified_name || '';
  const lineSpan = doc.start_line != null
    ? `L${doc.start_line}${doc.end_line != null && doc.end_line !== doc.start_line ? `-${doc.end_line}` : ''}`
    : '';
  const headerParts: string[] = [];
  if (relPath) headerParts.push(relPath);
  if (symbolName) headerParts.push(symbolName);
  if (lineSpan) headerParts.push(lineSpan);
  if (headerParts.length === 0) return String(body);
  return `[${headerParts.join(' | ')}]\n${body}`;
}

function _sigmoid(logit: number): number {
  if (logit >= 0) { const z = Math.exp(-logit); return 1 / (1 + z); }
  const z = Math.exp(logit); return z / (1 + z);
}

function _collectRerankMisses(
  cleanQuery: string,
  formatted: readonly string[],
  logits: Float64Array
): Array<{ idx: number; passage: string; cacheKey: string }> {
  const queryHash = hashNormalizedText(cleanQuery);
  const misses: Array<{ idx: number; passage: string; cacheKey: string }> = [];
  for (let i = 0; i < formatted.length; i++) {
    const cacheKey = `${RERANK_MODEL_REPO}:${queryHash}:${hashNormalizedText(formatted[i])}`;
    const cached = _lruGet(_RERANK_CACHE, cacheKey);
    if (cached !== null) logits[i] = cached;
    else misses.push({ idx: i, passage: formatted[i], cacheKey });
  }
  return misses;
}

async function _scoreRerankBatch(
  cleanQuery: string,
  slice: ReadonlyArray<{ idx: number; passage: string; cacheKey: string }>,
  pipeline: ModelSession,
  logits: Float64Array,
  maxLength: number
): Promise<void> {
  return _runSerialized('rerank', async () => {
    const queries = slice.map(() => cleanQuery);
    const passages = slice.map((m) => m.passage);
    const inputs = pipeline.tokenizer(queries, { text_pair: passages, padding: true, truncation: true, max_length: maxLength });
    let out: Record<string, unknown> | null = null;
    try {
      out = await pipeline.model(inputs);
      const logitTensor = out && (out.logits as DisposableTensor | undefined);
      if (!logitTensor || !logitTensor.data) {
        throw new EmbeddingRuntimeUnavailableError('Unexpected ONNX output tensor from MiniLM reranker.');
      }
      const stride = Array.isArray(logitTensor.dims) && logitTensor.dims.length === 2 ? logitTensor.dims[1] : 1;
      for (let i = 0; i < slice.length; i++) {
        const logit = Number(logitTensor.data[i * stride]);
        logits[slice[i].idx] = logit;
        _lruSet(_RERANK_CACHE, slice[i].cacheKey, logit);
      }
    } finally {
      _disposeTensorMap(out);
      _disposeTensorMap(inputs);
    }
  });
}

export async function rerank(
  query: unknown,
  documents: ReadonlyArray<string | RerankDocInput>,
  options: RerankOptions = {}
): Promise<Array<Record<string, unknown>>> {
  if (!Array.isArray(documents) || documents.length === 0) return [];
  if (!isSemanticSearchEnabled()) {
    throw new EmbeddingRuntimeUnavailableError(`Cross-encoder reranking requested while ${SEMANTIC_SEARCH_ENV} is disabled.`);
  }
  const topK = options.topK || documents.length;
  const batchSize = Math.max(1, Number(options.batchSize) || DEFAULT_RERANK_BATCH_SIZE);
  const maxLength = Math.max(32, Number(options.maxLength) || DEFAULT_RERANK_MAX_LENGTH);
  const cleanQuery = String(query || '');
  const preCharCap = maxLength * 16;
  const formatted = documents.map((d) => {
    const text = formatCodeForRerank(d);
    return text.length > preCharCap ? text.slice(0, preCharCap) : text;
  });
  const logits = new Float64Array(documents.length);
  const misses = _collectRerankMisses(cleanQuery, formatted, logits);

  if (misses.length > 0) {
    const pipeline = await getRerankPipeline();
    if (!pipeline) {
      throw new EmbeddingRuntimeUnavailableError(`Cross-encoder reranking requested while ${SEMANTIC_SEARCH_ENV} is disabled.`);
    }
    for (let start = 0; start < misses.length; start += batchSize) {
      await _scoreRerankBatch(cleanQuery, misses.slice(start, start + batchSize), pipeline, logits, maxLength);
    }
  }

  const scored = documents.map((doc, idx) => {
    const base = typeof doc === 'string' ? { text: doc } : { ...doc };
    return { ...base, index: idx, rerank_score: Number(_sigmoid(logits[idx]).toFixed(6)) };
  });
  scored.sort((a, b) => b.rerank_score - a.rerank_score);
  return scored.slice(0, topK).map((doc, r) => ({ ...doc, rank: r + 1 }));
}

export function hasLoadedPipelines(): boolean {
  return Boolean(_embedPipelinePromise || _rerankPipelinePromise || _embedLoaded || _rerankLoaded);
}

export async function disposePipelines(timeoutMs = 2000): Promise<void> {
  if (!_embedPipelinePromise && !_rerankPipelinePromise) {
    _clearPipelineSlot('embed');
    _clearPipelineSlot('rerank');
    return;
  }
  const prevEmbed = _embedPipelinePromise;
  const prevRerank = _rerankPipelinePromise;
  const activeQueues = Array.from(_SESSION_QUEUES.values());
  _clearPipelineSlot('embed');
  _clearPipelineSlot('rerank');

  const safeTimeout = Math.max(100, Number(timeoutMs) || 2000);
  const teardown = async (): Promise<void> => {
    if (activeQueues.length > 0) {
      await Promise.allSettled(activeQueues);
    }
    for (const p of [prevEmbed, prevRerank]) {
      if (!p) continue;
      try { await _disposePipeline(await p); } catch (err) { swallow(err, 'vector_pipeline#teardownPipeline'); }
    }
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      teardown(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, safeTimeout);
        if (timer && typeof timer.unref === 'function') timer.unref();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function setEmbedPipelineForTest(session: ModelSession | null): void {
  _embedPipelinePromise = session ? Promise.resolve(session) : null;
  _embedLoaded = Boolean(session);
  if (!session) _pipelineEpState.embed.selected = null;
}

export function setTransformersModuleForTest(mod: TransformersModuleLike | null): void {
  _tfModulePromise = mod ? Promise.resolve(mod) : null;
  _moduleLoadError = null;
}

export function resetExecutionProviderStateForTests(): void {
  _supportedDevices = null;
  _pipelineEpState.embed = _createEmptyPipelineEpState();
  _pipelineEpState.rerank = _createEmptyPipelineEpState();
  _fallbackSeq = 0;
}

export async function resetPipelinesForTest(): Promise<void> {
  _moduleLoadError = null;
  _tfModulePromise = null;
  _RERANK_CACHE.clear();
  resetExecutionProviderStateForTests();
  await disposePipelines(2000);
}

export { isSemanticSearchEnabled, normalizeForEmbedding, hashNormalizedText, makeEmbedCacheKey, embedThreadCount };
