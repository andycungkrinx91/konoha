/**
 * Hardware-accelerated Playwright Chromium + Three/Threlte WebGL2 + FFmpeg video renderer
 * for Yamanaka v4 (`sai_visual_render`) across all 2D anime scene genres.
 *
 * Deliberately avoids `src/workflow/tokubetsu-scribe/chromium_utils.ts` because that helper
 * injects `--disable-gpu` for HTML/PDF capture. Uses `resolveStageCompute` instead.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { detectComputeHardware, resolveStageCompute, type EffectiveComputeMode } from './compute_selector';
import {
  GPU_CHROMIUM_ARGS,
  IGPU_CHROMIUM_ARGS,
  SWIFTSHADER_CHROMIUM_ARGS,
  captureCanvasPng,
  closeEpisodeResources,
  ensurePlaywrightBrowsersPath,
  isLocalhostRouteUrl,
  openStageSession,
  startEpisodePreviewServer,
  validatePngHeader,
  type PlaywrightBrowserLike,
  type PlaywrightLike,
  type PlaywrightPageLike
} from './threlte_video_server';
import { swallow } from '../../swallowed_error';

declare const window: {
  __renderFrame?: (frameIndex: number, totalFrames: number, fps: number) => Promise<unknown> | unknown;
};

export { GPU_CHROMIUM_ARGS, IGPU_CHROMIUM_ARGS, SWIFTSHADER_CHROMIUM_ARGS };

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 720;
const DEFAULT_FPS = 24;
const nvencProbeCache = new Map<string, boolean>();

export type ThrelteEncoder = 'h264_nvenc' | 'libx264';
export type AnimeSceneType = 'dialogue' | 'slice_of_life' | 'drama' | 'study' | 'indoor' | 'ambient' | 'action' | 'combat' | string;

export interface ThrelteRenderProgressEvent {
  phase: 'stage_ready' | 'rendering_frames' | 'mux_completed';
  frameIndex: number;
  totalFrames: number;
  percent: number;
}

export interface ThrelteRenderConfig {
  requestedMode: string;
  effectiveMode: EffectiveComputeMode;
  backend: string;
  encoder: ThrelteEncoder;
  chromiumArgs: readonly string[];
  autoFallbackApplied: boolean;
  fallbackReason: string | null;
  preferredBackend: string | null;
  preferredBackendApplied: boolean;
}

export interface ThrelteRenderOptions {
  computeMode?: string;
  preferredBackend?: string;
  hardwareOverrides?: Record<string, unknown>;
  width?: number;
  height?: number;
  audioPath?: string | null;
  mixAudioPath?: string | null;
  videoFileName?: string;
  stageUrl?: string;
  stageHtml?: string;
  webUiDir?: string;
  cacheDir?: string;
  chromePath?: string;
  timeoutMs?: number;
  canvasSelector?: string;
  allowEncoderFallback?: boolean;
  playwright?: PlaywrightLike;
  ffmpegBin?: string;
  crf?: number;
  preset?: string;
  onProgress?: (event: ThrelteRenderProgressEvent) => void;
}

export interface FfmpegMuxOptions {
  fps?: number;
  encoder?: string;
  effectiveMode?: EffectiveComputeMode;
  audioPath?: string | null;
  mixAudioPath?: string | null;
  outputPath: string;
  crf?: number;
  preset?: string;
}

export interface EpisodeCueLike {
  id?: string;
  speaker?: string;
  start?: number;
  end?: number;
  frame?: number;
  startFrame?: number;
  at?: number;
  time?: number;
}

export interface EpisodeSpecLike {
  title?: string;
  version?: string;
  biome?: string;
  sceneType?: AnimeSceneType;
  fps?: number;
  totalFrames: number;
  width?: number;
  height?: number;
  aiImageGeneration?: boolean;
  lightingPreset?: string;
  cameraRail?: object;
  threlteStage?: object;
  shots?: ReadonlyArray<{ id?: number | string; name?: string; a?: number; b?: number; light?: string }>;
  cues?: ReadonlyArray<EpisodeCueLike>;
  dialogueCues?: ReadonlyArray<EpisodeCueLike>;
  motionCues?: ReadonlyArray<EpisodeCueLike>;
  beats?: ReadonlyArray<EpisodeCueLike>;
  beatFrames?: ReadonlyArray<number>;
  audioMixPath?: string;
}

export interface ThrelteRenderResult {
  videoPath: string;
  contactFrames: number[];
  frameCount: number;
  compute: {
    effectiveMode: EffectiveComputeMode;
    backend: string;
    encoder: ThrelteEncoder;
    autoFallbackApplied: boolean;
  };
}

export interface SaiVisualRenderAdapterOptions extends ThrelteRenderOptions {
  outDir?: string;
  baseOutDir?: string;
  spec?: EpisodeSpecLike;
  resolveOutDir?: (state: Record<string, unknown>) => string;
  runner?: (
    spec: EpisodeSpecLike,
    outDir: string,
    options?: ThrelteRenderOptions
  ) => Promise<ThrelteRenderResult>;
}

export function isFfmpegAvailable(ffmpegBin = 'ffmpeg'): boolean {
  const bin = String(ffmpegBin || 'ffmpeg').trim() || 'ffmpeg';
  try {
    const res = spawnSync(bin, ['-version'], {
      encoding: 'utf8',
      timeout: 2000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return !res.error && res.status === 0;
  } catch (err) {
    swallow(err, 'threlte_video_renderer#probeFfmpeg');
    return false;
  }
}

export function isFfmpegNvencAvailable(ffmpegBin = 'ffmpeg'): boolean {
  const bin = String(ffmpegBin || 'ffmpeg').trim() || 'ffmpeg';
  if (nvencProbeCache.has(bin)) return nvencProbeCache.get(bin)!;
  try {
    const res = spawnSync(bin, ['-hide_banner', '-encoders'], {
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const available = !res.error && res.status === 0 && /\bh264_nvenc\b/.test(res.stdout || '');
    nvencProbeCache.set(bin, available);
    return available;
  } catch (err) {
    swallow(err, 'threlte_video_renderer#probeNvenc');
    nvencProbeCache.set(bin, false);
    return false;
  }
}

export function resolveThrelteRenderConfig(options: ThrelteRenderOptions = {}): ThrelteRenderConfig {
  const requestedMode = String(options.computeMode || 'auto').toLowerCase();
  const overrides = (options.hardwareOverrides || {}) as Record<string, unknown>;
  const hasOverrides = Object.keys(overrides).length > 0;
  const hardware = detectComputeHardware(overrides);
  const compute = resolveStageCompute(requestedMode, options as Record<string, unknown>);
  const effectiveMode: EffectiveComputeMode = compute.effectiveMode;

  let nvencReady = false;
  if (effectiveMode === 'gpu' || effectiveMode === 'igpu') {
    if (hasOverrides && overrides.hasNvenc !== undefined) {
      nvencReady = Boolean(overrides.hasNvenc);
    } else if (hasOverrides && effectiveMode === 'gpu' && ['CUDA', 'OPTIX'].includes(compute.backend.toUpperCase())) {
      nvencReady = true;
    } else if (hardware.hasNvenc) {
      nvencReady = isFfmpegNvencAvailable(options.ffmpegBin || 'ffmpeg');
    }
  }

  const encoder: ThrelteEncoder = nvencReady ? 'h264_nvenc' : 'libx264';
  const chromiumArgs = effectiveMode === 'gpu'
    ? GPU_CHROMIUM_ARGS
    : effectiveMode === 'igpu'
      ? IGPU_CHROMIUM_ARGS
      : SWIFTSHADER_CHROMIUM_ARGS;

  return {
    requestedMode: String(compute.requestedMode || requestedMode),
    effectiveMode,
    backend: String(compute.backend || (effectiveMode === 'gpu' ? 'CUDA' : effectiveMode === 'igpu' ? 'IGPU' : 'CPU')),
    encoder,
    chromiumArgs,
    autoFallbackApplied: Boolean(compute.autoFallbackApplied),
    fallbackReason: compute.fallbackReason ? String(compute.fallbackReason) : null,
    preferredBackend: compute.preferredBackend ? String(compute.preferredBackend) : null,
    preferredBackendApplied: Boolean(compute.preferredBackendApplied)
  };
}

export function buildFfmpegMuxArgs(opts: FfmpegMuxOptions): string[] {
  if (!opts || typeof opts.outputPath !== 'string' || !opts.outputPath.trim()) {
    throw new Error('buildFfmpegMuxArgs requires a non-empty outputPath');
  }
  const fps = opts.fps === undefined ? DEFAULT_FPS : Number(opts.fps);
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error(`buildFfmpegMuxArgs requires a positive fps, received ${String(opts.fps)}`);
  }

  const audioPath = opts.audioPath ?? opts.mixAudioPath ?? null;
  const hasAudio = Boolean(audioPath && String(audioPath).trim());
  const encoder: ThrelteEncoder = opts.encoder === 'h264_nvenc' || (!opts.encoder && opts.effectiveMode === 'gpu')
    ? 'h264_nvenc'
    : 'libx264';

  const args: string[] = [
    '-loglevel', 'error',
    '-y',
    '-f', 'image2pipe',
    '-framerate', String(fps),
    '-c:v', 'png',
    '-i', 'pipe:0'
  ];

  if (hasAudio) args.push('-i', String(audioPath));

  if (encoder === 'h264_nvenc') {
    args.push('-c:v', 'h264_nvenc', '-preset', opts.preset || 'p4', '-pix_fmt', 'yuv420p');
  } else {
    args.push('-c:v', 'libx264', '-crf', String(opts.crf ?? 18), '-pix_fmt', 'yuv420p');
  }

  if (hasAudio) {
    args.push('-c:a', 'aac', '-ac', '2', '-shortest');
  } else {
    args.push('-an');
  }

  args.push(opts.outputPath);
  return args;
}

function addCueStartFrames(
  cues: ReadonlyArray<EpisodeCueLike> | undefined,
  fps: number,
  clampFrame: (f: number) => number,
  out: Set<number>
): void {
  for (const cue of Array.isArray(cues) ? cues : []) {
    if (!cue || typeof cue !== 'object') continue;
    if (typeof cue.frame === 'number' && Number.isFinite(cue.frame)) {
      out.add(clampFrame(cue.frame));
    } else if (typeof cue.startFrame === 'number' && Number.isFinite(cue.startFrame)) {
      out.add(clampFrame(cue.startFrame));
    } else if (typeof cue.start === 'number' && Number.isFinite(cue.start)) {
      out.add(clampFrame(Math.round(cue.start * fps)));
    } else if (typeof cue.at === 'number' && Number.isFinite(cue.at)) {
      out.add(clampFrame(Math.round(cue.at * fps)));
    } else if (typeof cue.time === 'number' && Number.isFinite(cue.time)) {
      out.add(clampFrame(Math.round(cue.time * fps)));
    }
  }
}

export function extractContactFrames(spec: EpisodeSpecLike): number[] {
  if (!spec || !Number.isInteger(spec.totalFrames) || spec.totalFrames <= 0) {
    throw new Error('extractContactFrames requires a spec with positive integer totalFrames');
  }

  const maxFrame = spec.totalFrames - 1;
  const fps = Number.isFinite(spec.fps) && Number(spec.fps) > 0 ? Number(spec.fps) : DEFAULT_FPS;
  const clampFrame = (frame: number): number => Math.min(maxFrame, Math.max(0, Math.round(frame)));
  const frames = new Set<number>([0, maxFrame]);

  for (const shot of Array.isArray(spec.shots) ? spec.shots : []) {
    if (shot && typeof shot.a === 'number' && Number.isFinite(shot.a) && shot.a >= 0 && shot.a < spec.totalFrames) {
      frames.add(clampFrame(shot.a));
    }
  }

  addCueStartFrames(spec.cues, fps, clampFrame, frames);
  addCueStartFrames(spec.dialogueCues, fps, clampFrame, frames);
  addCueStartFrames(spec.motionCues, fps, clampFrame, frames);

  for (const beat of Array.isArray(spec.beats) ? spec.beats : []) {
    if (!beat || typeof beat !== 'object') continue;
    if (typeof beat.frame === 'number' && Number.isFinite(beat.frame)) frames.add(clampFrame(beat.frame));
    if (typeof beat.start === 'number' && Number.isFinite(beat.start)) frames.add(clampFrame(Math.round(beat.start * fps)));
    if (typeof beat.end === 'number' && Number.isFinite(beat.end)) frames.add(clampFrame(Math.round(beat.end * fps) - 1));
  }

  if (Array.isArray(spec.beatFrames)) {
    for (const frame of spec.beatFrames) {
      if (typeof frame === 'number' && Number.isFinite(frame)) frames.add(clampFrame(frame));
    }
  }

  return [...frames].sort((a, b) => a - b);
}

function ensureEvenDimension(raw: unknown, fallback: number): number {
  const n = Math.max(64, Math.min(4096, Math.round(Number(raw) || fallback)));
  return n % 2 === 0 ? n : n + 1;
}

function writePipeChunk(proc: ChildProcess, chunk: Buffer): Promise<void> {
  if (!proc.stdin || proc.stdin.destroyed) {
    return Promise.reject(new Error('ffmpeg stdin closed unexpectedly'));
  }
  if (proc.stdin.write(chunk)) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      proc.stdin?.off('drain', onDrain);
      proc.stdin?.off('error', onError);
    };
    const onDrain = (): void => { cleanup(); resolve(); };
    const onError = (err: Error): void => { cleanup(); reject(err); };
    proc.stdin?.once('drain', onDrain);
    proc.stdin?.once('error', onError);
  });
}

async function muxFramesWithFfmpeg(
  page: PlaywrightPageLike,
  spec: EpisodeSpecLike,
  ffmpegArgs: readonly string[],
  options: ThrelteRenderOptions
): Promise<void> {
  const fps = Number(spec.fps) || DEFAULT_FPS;
  const totalFrames = spec.totalFrames;
  const proc = spawn(options.ffmpegBin || 'ffmpeg', [...ffmpegArgs], { stdio: ['pipe', 'ignore', 'pipe'] });
  const stderrChunks: Buffer[] = [];
  proc.stderr?.on('data', (d: Buffer) => stderrChunks.push(d));

  let stdinError: Error | null = null;
  proc.stdin?.on('error', (err: Error) => { stdinError = err; });
  const exitPromise = new Promise<number | null>((resolve, reject) => {
    proc.once('error', reject);
    proc.once('close', (code) => resolve(code));
  });

  const step = Math.max(1, Math.floor(totalFrames / 20));
  const reportProgress = (frameIndex: number): void => {
    if (typeof options.onProgress !== 'function') return;
    const done = frameIndex + 1;
    const percent = Math.min(99, Math.round((done / totalFrames) * 100));
    options.onProgress({ phase: 'rendering_frames', frameIndex: done, totalFrames, percent });
  };

  try {
    for (let frameIndex = 0; frameIndex < totalFrames; frameIndex += 1) {
      await page.evaluate(async (args: { frameIndex: number; totalFrames: number; fps: number }) => {
        if (typeof window.__renderFrame !== 'function') throw new Error('window.__renderFrame is missing');
        await window.__renderFrame(args.frameIndex, args.totalFrames, args.fps);
      }, { frameIndex, totalFrames, fps });

      const pngBuf = await captureCanvasPng(page, options.canvasSelector);
      if (!validatePngHeader(pngBuf)) {
        throw new Error(`Captured frame ${frameIndex} did not produce valid PNG bytes`);
      }
      await writePipeChunk(proc, pngBuf);
      if (frameIndex === 0 || frameIndex === totalFrames - 1 || (frameIndex + 1) % step === 0) {
        reportProgress(frameIndex);
      }
    }
    proc.stdin?.end();
    const exitCode = await exitPromise;
    if (exitCode !== 0 || stdinError) {
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      throw new Error(`ffmpeg mux failed: ${stderr || (stdinError ? (stdinError as Error).message : `exit code ${exitCode}`)}`);
    }
    if (typeof options.onProgress === 'function') {
      options.onProgress({ phase: 'mux_completed', frameIndex: totalFrames, totalFrames, percent: 100 });
    }
  } catch (err) {
    try { proc.kill('SIGKILL'); } catch (killErr) { swallow(killErr, 'threlte_video_renderer#killFfmpeg'); }
    throw err;
  }
}

function resolveEpisodeAudioPath(outDir: string, options: ThrelteRenderOptions): string | null {
  const explicit = options.audioPath ?? options.mixAudioPath;
  if (explicit !== undefined && explicit !== null && String(explicit).trim()) {
    const resolved = path.resolve(String(explicit));
    if (!fs.existsSync(resolved)) throw new Error(`Audio file not found: ${resolved}`);
    return resolved;
  }
  const defaultMix = path.join(outDir, 'mix.wav');
  return fs.existsSync(defaultMix) ? defaultMix : null;
}

export async function renderEpisodeWithThrelte(
  spec: EpisodeSpecLike,
  outDir: string,
  options: ThrelteRenderOptions = {}
): Promise<ThrelteRenderResult> {
  if (!spec || !Number.isInteger(spec.totalFrames) || spec.totalFrames <= 0) {
    throw new Error('renderEpisodeWithThrelte requires a spec with positive integer totalFrames');
  }
  const fps = Number(spec.fps);
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('renderEpisodeWithThrelte requires a positive fps');
  if (spec.aiImageGeneration === true) {
    throw new Error('StorySpecV4 forbids external AI image generation (aiImageGeneration must be false)');
  }
  if (!outDir || typeof outDir !== 'string' || !outDir.trim()) {
    throw new Error('renderEpisodeWithThrelte requires a valid outDir');
  }
  if (options.stageUrl && !isLocalhostRouteUrl(options.stageUrl)) {
    throw new Error(`Refusing non-localhost stageUrl: ${options.stageUrl}`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const width = ensureEvenDimension(options.width ?? spec.width, DEFAULT_WIDTH);
  const height = ensureEvenDimension(options.height ?? spec.height, DEFAULT_HEIGHT);
  const videoPath = path.join(outDir, options.videoFileName || 'episode.mp4');
  const audioPath = resolveEpisodeAudioPath(outDir, options);
  const contactFrames = extractContactFrames(spec);
  const config = resolveThrelteRenderConfig(options);

  let effectiveMode: EffectiveComputeMode = config.effectiveMode;
  let backend = config.backend;
  let encoder: ThrelteEncoder = config.encoder;
  let autoFallbackApplied = config.autoFallbackApplied;

  ensurePlaywrightBrowsersPath();
  const playwright = options.playwright || (require('playwright') as PlaywrightLike);

  let previewServer = null;
  let browser: PlaywrightBrowserLike | null = null;

  try {
    let stageUrl = options.stageUrl || '';
    if (!stageUrl) {
      const started = await startEpisodePreviewServer(options);
      previewServer = started.server;
      stageUrl = started.stageUrl;
    }

    let page: PlaywrightPageLike;
    try {
      const session = await openStageSession(playwright, config.chromiumArgs, stageUrl, spec, width, height, options);
      browser = session.browser;
      page = session.page;
    } catch (gpuErr) {
      if (effectiveMode !== 'gpu' && effectiveMode !== 'igpu') throw gpuErr;
      swallow(gpuErr, 'threlte_video_renderer#gpuLaunchFallback');
      effectiveMode = 'cpu';
      backend = 'CPU';
      encoder = 'libx264';
      autoFallbackApplied = true;
      const fallback = await openStageSession(playwright, SWIFTSHADER_CHROMIUM_ARGS, stageUrl, spec, width, height, options);
      browser = fallback.browser;
      page = fallback.page;
    }

    if (typeof options.onProgress === 'function') {
      options.onProgress({ phase: 'stage_ready', frameIndex: 0, totalFrames: spec.totalFrames, percent: 5 });
    }

    const primaryArgs = buildFfmpegMuxArgs({
      fps,
      encoder,
      effectiveMode,
      audioPath,
      outputPath: videoPath,
      crf: options.crf,
      preset: options.preset
    });

    try {
      await muxFramesWithFfmpeg(page, spec, primaryArgs, options);
    } catch (muxErr) {
      if (encoder !== 'h264_nvenc' || options.allowEncoderFallback === false) throw muxErr;
      swallow(muxErr, 'threlte_video_renderer#nvencFallback');
      if (effectiveMode !== 'igpu') {
        effectiveMode = 'cpu';
        backend = 'CPU';
      }
      encoder = 'libx264';
      autoFallbackApplied = true;
      const cpuArgs = buildFfmpegMuxArgs({
        fps,
        encoder: 'libx264',
        effectiveMode: 'cpu',
        audioPath,
        outputPath: videoPath,
        crf: options.crf
      });
      await muxFramesWithFfmpeg(page, spec, cpuArgs, options);
    }

    return {
      videoPath,
      contactFrames,
      frameCount: spec.totalFrames,
      compute: { effectiveMode, backend, encoder, autoFallbackApplied }
    };
  } finally {
    await closeEpisodeResources(browser, previewServer);
  }
}

export function createSaiVisualRenderAdapter(options: SaiVisualRenderAdapterOptions = {}) {
  const runner = options.runner || renderEpisodeWithThrelte;
  return async (state: Record<string, unknown>) => {
    const spec = (state?.storySpec ?? options.spec) as EpisodeSpecLike | undefined;
    if (!spec) throw new Error('sai_visual_render requires state.storySpec');
    const threadId = typeof state?.threadId === 'string' && state.threadId.trim() ? state.threadId.trim() : 'episode';
    const outDir = options.resolveOutDir
      ? options.resolveOutDir(state)
      : options.outDir || path.join(options.baseOutDir || path.join(os.tmpdir(), 'konoha-yamanaka-v4'), threadId);

    const resolvedAudioPath = options.audioPath
      ?? options.mixAudioPath
      ?? (typeof state?.masterAudioPath === 'string' && state.masterAudioPath.trim() ? state.masterAudioPath : undefined)
      ?? (typeof spec.audioMixPath === 'string' && spec.audioMixPath.trim() ? spec.audioMixPath : undefined);
    const effectiveOptions: ThrelteRenderOptions = resolvedAudioPath
      ? { ...options, audioPath: resolvedAudioPath }
      : options;

    const result = await runner(spec, outDir, effectiveOptions);
    const contactFrames = Array.isArray(result?.contactFrames) && result.contactFrames.length > 0
      ? result.contactFrames
      : extractContactFrames(spec);
    const computeBackend = result?.compute?.backend ?? resolveThrelteRenderConfig(options).backend;

    return {
      renderedVideoPath: result?.videoPath ?? null,
      contactFrames,
      computeBackend: computeBackend ? String(computeBackend) : null
    };
  };
}
