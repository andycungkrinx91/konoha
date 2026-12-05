'use strict';

/**
 * Shared validation, storyboard panel projection, job persistence, and path-confined
 * range helpers for Yamanaka Studio HTTP routes.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ThrelteLightingPreset, VfxThemeKind } from '@konoha/contracts';
import { swallow } from '@konoha/kernel';
import { requireHostModule, loadOptionalHostModule } from '../../../host_bridges.js';

const threlteServer = requireHostModule<any>('mcp/three_asset/threlte_video_server');
const threlteRenderer = requireHostModule<any>('mcp/three_asset/threlte_video_renderer');
const storageManager = requireHostModule<any>('mcp/three_asset/storage_manager');
const storySchema = requireHostModule<any>('workflow/yamanaka/video_v4/story_schema');
const promptToSpec = requireHostModule<any>('workflow/yamanaka/video_v4/prompt_to_spec');
const videoV4Graph = requireHostModule<any>('workflow/yamanaka/video_v4/graph');

const { ensurePlaywrightBrowsersPath, resolveChromeExecutable } = threlteServer;
const { isFfmpegAvailable } = threlteRenderer;
const { getOutputRoot } = storageManager;
const { LIGHTING_PRESETS, VFX_THEMES, STORY_STAGES } = storySchema;
const { applyLlmStoryboardToSpec } = promptToSpec;

export type { ThrelteLightingPreset, VfxThemeKind };
type StoryStageKind = 'sprite' | 'art';
export type AnyRec = Record<string, unknown>;

export interface PromptToSpecOptions {
  title?: string;
  durationSeconds?: number;
  fps?: number;
  shotCount?: number;
  stage?: StoryStageKind;
  biome?: string;
  sceneType?: string;
  lightingPreset?: ThrelteLightingPreset;
  vfxTheme?: VfxThemeKind;
  soundLanguage?: string;
  translateTo?: string;
  [key: string]: unknown;
}

export interface CameraRailKeyframe {
  frame: number;
  fov?: number;
  dutchDeg?: number;
  position: number[];
  [key: string]: unknown;
}

export interface CameraRailSpec {
  keyframes?: CameraRailKeyframe[];
  [key: string]: unknown;
}

export interface ThrelteStageSpec {
  vfxTheme?: string;
  [key: string]: unknown;
}

export interface CharacterSpecV4 {
  id: string;
  name?: string;
  [key: string]: unknown;
}

export interface ShotSpecV4 {
  id: string;
  name?: string;
  a: number;
  b: number;
  light?: string;
  sceneType?: string;
  vfxTheme?: string;
  [key: string]: unknown;
}

export interface DialogueCueV4 {
  start: number;
  end: number;
  subtitle?: string;
  text?: string;
  speaker?: string | null;
  [key: string]: unknown;
}

export interface MotionCueV4 {
  actor: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

export interface StorySpecV4 {
  fps: number;
  totalFrames?: number;
  title?: string;
  stage?: StoryStageKind;
  characters?: CharacterSpecV4[];
  shots?: ShotSpecV4[];
  cues?: DialogueCueV4[];
  motionCues?: MotionCueV4[];
  beatFrames?: number[];
  cameraRail?: CameraRailSpec;
  threlteStage?: ThrelteStageSpec;
  sceneType?: string;
  [key: string]: unknown;
}

export const JOB_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

export interface AnimeJobRecord {
  job_id: string;
  status: 'queued' | 'compiling' | 'rendering' | 'completed' | 'failed';
  title: string;
  prompt: string | null;
  computeMode: string;
  effectiveMode: string;
  backend: string;
  encoder: string;
  autoFallbackApplied: boolean;
  fallbackReason: string | null;
  width: number;
  height: number;
  fps: number;
  totalFrames: number;
  progress: number;
  video_url: string;
  stream_url: string;
  error: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  events: AnyRec[];
}

export function resolveStudioAnimeRoot(): string {
  return path.join(getOutputRoot(), 'anime-studio');
}

export function checkFfmpegAvailable(): boolean {
  try {
    return Boolean(isFfmpegAvailable());
  } catch (err) {
    swallow(err, 'yamanaka_studio#checkFfmpeg');
    return false;
  }
}

export function checkChromiumAvailable(): boolean {
  try {
    ensurePlaywrightBrowsersPath();
    const configured = resolveChromeExecutable();
    if (configured && fs.existsSync(configured)) return true;
    const pw = loadOptionalHostModule<{ chromium?: { executablePath?: () => string } }>('playwright');
    const exePath = typeof pw?.chromium?.executablePath === 'function' ? pw.chromium.executablePath() : '';
    return Boolean(exePath && fs.existsSync(exePath));
  } catch (err) {
    swallow(err, 'yamanaka_studio#checkChromium');
    return false;
  }
}

export function decodeJobId(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return JOB_ID_RE.test(decoded) ? decoded : null;
  } catch (err) {
    swallow(err, 'yamanaka_studio#decodeJobId');
    return null;
  }
}

export function clampEvenDimension(raw: unknown, fallback: number): number | null {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  const clamped = Math.max(64, Math.min(4096, Math.round(num)));
  return clamped % 2 === 0 ? clamped : clamped + 1 > 4096 ? clamped - 1 : clamped + 1;
}

function parseOptionalBoundedInt(
  raw: unknown,
  min: number,
  max: number,
  label: string
): { ok: true; value?: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: undefined };
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    return { ok: false, error: `${label} must be an integer between ${min} and ${max}` };
  }
  return { ok: true, value: n };
}

export function validateSpecCompileOptions(
  body: AnyRec
): { ok: true; options: PromptToSpecOptions } | { ok: false; error: string } {
  const durationCheck = parseOptionalBoundedInt(body.durationSeconds, 4, 180, 'durationSeconds');
  if (!durationCheck.ok) return durationCheck;
  const fpsCheck = parseOptionalBoundedInt(body.fps, 1, 120, 'fps');
  if (!fpsCheck.ok) return fpsCheck;
  const shotCheck = parseOptionalBoundedInt(body.shotCount, 1, 32, 'shotCount');
  if (!shotCheck.ok) return shotCheck;

  const lightingPreset = body.lightingPreset ? String(body.lightingPreset).trim() : undefined;
  if (lightingPreset && !LIGHTING_PRESETS.includes(lightingPreset as ThrelteLightingPreset)) {
    return { ok: false, error: `Invalid lightingPreset '${lightingPreset}'` };
  }
  const vfxTheme = body.vfxTheme ? String(body.vfxTheme).trim() : undefined;
  if (vfxTheme && !VFX_THEMES.includes(vfxTheme as VfxThemeKind)) {
    return { ok: false, error: `Invalid vfxTheme '${vfxTheme}'` };
  }
  const rawStage = body.stage ?? body.engine;
  const stage = typeof rawStage === 'string' && rawStage.trim() ? rawStage.trim().toLowerCase() : undefined;
  if (stage !== undefined && (!Array.isArray(STORY_STAGES) || !STORY_STAGES.includes(stage))) {
    return { ok: false, error: `Invalid stage '${stage}'` };
  }

  return {
    ok: true,
    options: {
      title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined,
      durationSeconds: durationCheck.value,
      fps: fpsCheck.value,
      shotCount: shotCheck.value,
      stage: stage as StoryStageKind | undefined,
      biome: typeof body.biome === 'string' && body.biome.trim() ? body.biome.trim() : undefined,
      sceneType: typeof body.sceneType === 'string' && body.sceneType.trim() ? body.sceneType.trim() : undefined,
      lightingPreset: lightingPreset as ThrelteLightingPreset | undefined,
      vfxTheme: vfxTheme as VfxThemeKind | undefined,
      soundLanguage: typeof body.soundLanguage === 'string' && body.soundLanguage.trim() ? body.soundLanguage.trim() : undefined,
      translateTo: typeof body.translateTo === 'string' && body.translateTo.trim() ? body.translateTo.trim() : undefined
    }
  };
}

export interface LlmArtworkSceneEntry {
  shotId: string;
  name: string;
  caption: string;
  svg: string;
  layers?: Record<string, string>;
}

export interface DistinctLlmArtResult {
  ok: true;
  artwork: { mode: 'llm_svg'; modelUsed: string; scenes: LlmArtworkSceneEntry[] };
}

export interface DistinctLlmArtFailure {
  ok: false;
  error: string;
  attemptedModels: string[];
  partialScenes?: LlmArtworkSceneEntry[];
}

export interface LlmStoryboardArtwork {
  mode: 'llm_svg';
  modelUsed: string;
  title?: string;
  artStyle?: string;
  characters?: ReadonlyArray<AnyRec>;
  scenes: LlmArtworkSceneEntry[];
}

export async function synthesizeDistinctPanelScenes(
  synthesizer: (opts: {
    prompt: string;
    preset?: string;
    model?: string | null;
    shots?: AnyRec[];
    characters?: readonly AnyRec[];
    stream?: boolean;
    onProgress?: (progress: AnyRec) => void;
  }) => Promise<AnyRec>,
  opts: {
    prompt: string;
    preset: string;
    model: string | null;
    shots: AnyRec[];
    characters?: readonly AnyRec[];
    stream?: boolean;
    onProgress?: (progress: AnyRec) => void;
  }
): Promise<{ ok: true; artwork: LlmStoryboardArtwork } | DistinctLlmArtFailure> {
  const res = await synthesizer({ ...opts, stream: opts.stream !== false });
  if (!res || res.ok !== true) {
    return {
      ok: false,
      error: String(res?.error || '2D LLM synthesis failed'),
      attemptedModels: Array.isArray(res?.attemptedModels) ? (res.attemptedModels as string[]) : []
    };
  }
  const rawScenes = Array.isArray(res.scenes) ? (res.scenes as LlmArtworkSceneEntry[]) : [];
  const seenSvgs = new Set<string>();
  const distinct: LlmArtworkSceneEntry[] = [];
  for (const scene of rawScenes) {
    const svg = typeof scene?.svg === 'string' ? scene.svg.trim() : '';
    if (!svg) continue;
    const norm = svg.replace(/\s+/g, ' ');
    if (seenSvgs.has(norm)) continue;
    seenSvgs.add(norm);
    distinct.push(scene);
  }
  const expected = Math.max(1, opts.shots.length);
  if (distinct.length < expected) {
    return {
      ok: false,
      error: `Model returned ${distinct.length} distinct 2D scene(s) for ${expected} shots.`,
      attemptedModels: Array.isArray(res.attemptedModels) ? (res.attemptedModels as string[]) : [],
      partialScenes: distinct
    };
  }
  return {
    ok: true,
    artwork: {
      mode: 'llm_svg',
      modelUsed: String(res.modelUsed || opts.model || 'llm'),
      ...(typeof res.title === 'string' && res.title.trim() ? { title: res.title.trim() } : {}),
      ...(typeof res.artStyle === 'string' && res.artStyle.trim() ? { artStyle: res.artStyle.trim() } : {}),
      ...(Array.isArray(res.characters) && res.characters.length > 0 ? { characters: res.characters as ReadonlyArray<AnyRec> } : {}),
      scenes: distinct.slice(0, expected)
    }
  };
}

/** Merge LLM-generated storyboard characters, shot descriptions, and dialogue into StorySpecV4. */
export function mergeLlmStoryboardIntoSpec(
  spec: StorySpecV4,
  artwork: LlmStoryboardArtwork,
  explicitTitle?: string
): StorySpecV4 {
  return applyLlmStoryboardToSpec(spec, artwork, explicitTitle) as StorySpecV4;
}

/** Merge synthesized LLM SVGs and rich storyboard fields onto projected panels. */
export function projectPanelsWithLlmScenes(
  basePanels: AnyRec[],
  panelScenes: LlmArtworkSceneEntry[]
): AnyRec[] {
  return basePanels.map((panel, idx) => {
    const scene = panelScenes[idx] as (LlmArtworkSceneEntry & AnyRec) | undefined;
    if (!scene) return panel;
    return {
      ...panel,
      svg: scene.svg,
      caption: scene.caption || panel.subtitleText || panel.name,
      ...(typeof scene.description === 'string' && scene.description ? { description: scene.description } : {}),
      ...(typeof scene.cameraAngle === 'string' && scene.cameraAngle ? { cameraAngle: scene.cameraAngle } : {}),
      ...(typeof scene.actionBeat === 'string' && scene.actionBeat ? { actionBeat: scene.actionBeat } : {}),
      ...(typeof scene.dialogue === 'string' && scene.dialogue ? { dialogue: scene.dialogue } : {}),
      ...(scene.layers ? { layers: scene.layers } : {})
    };
  });
}

function buildCameraHint(spec: StorySpecV4, startFrame: number, endFrame: number): string {
  const keyframes = spec.cameraRail?.keyframes || [];
  if (keyframes.length === 0) return 'Static camera';
  let startKf = keyframes[0];
  let endKf = keyframes[keyframes.length - 1];
  for (const kf of keyframes) {
    if (kf.frame <= startFrame) startKf = kf;
    if (kf.frame >= endFrame) {
      endKf = kf;
      break;
    }
  }
  return `FOV ${startKf.fov ?? 40}deg, dutch ${startKf.dutchDeg ?? 0}deg, track [${startKf.position.join(', ')}] -> [${endKf.position.join(', ')}]`;
}

export function buildStoryboardPanels(spec: StorySpecV4): AnyRec[] {
  const charMap = new Map((spec.characters || []).map((c) => [c.id, c.name || c.id]));
  const cues = spec.cues || [];
  const motions = spec.motionCues || [];

  return (spec.shots || []).map((shot) => {
    const startSec = Number((shot.a / spec.fps).toFixed(2));
    const endSec = Number((shot.b / spec.fps).toFixed(2));
    const primaryCue = cues.find((c) => c.start < endSec && c.end > startSec) || null;
    const speakerName = primaryCue
      ? String(primaryCue.speakerName || charMap.get(primaryCue.speaker || '') || primaryCue.speaker || '')
      : null;
    const activeActors = motions
      .filter((m) => m.start < endSec && m.end > startSec)
      .map((m) => charMap.get(m.actor) || m.actor);
    const actors = activeActors.length > 0
      ? [...new Set(activeActors)]
      : (spec.characters || []).map((c) => c.name || c.id);

    return {
      shotId: shot.id,
      name: shot.name,
      startFrame: shot.a,
      endFrame: shot.b,
      startSec,
      endSec,
      light: shot.light,
      sceneType: shot.sceneType || spec.sceneType || 'ambient',
      vfxTheme: shot.vfxTheme || spec.threlteStage?.vfxTheme || 'ambient',
      ...(shot.description ? { description: shot.description } : {}),
      ...(shot.cameraAngle ? { cameraAngle: shot.cameraAngle } : {}),
      ...(shot.actionBeat ? { actionBeat: shot.actionBeat } : {}),
      subtitleText: primaryCue ? (primaryCue.subtitle || primaryCue.text || '') : '',
      speaker: primaryCue ? primaryCue.speaker : null,
      speakerName,
      cameraHint: buildCameraHint(spec, shot.a, shot.b),
      actors
    };
  });
}

const VALID_V4_SOUND = new Set(['ja', 'en', 'id']);
const VALID_V4_SUBTITLE = new Set(['id', 'en', 'ja', 'none']);

export interface AnimeRenderRunnerResult {
  videoPath?: string;
  frameCount?: number;
  contactFrames?: unknown[];
  compute?: { effectiveMode?: string; backend?: string; encoder?: string; autoFallbackApplied?: boolean };
}

/**
 * Execute the production Yamanaka v4 LangGraph workflow for HTTP/SSE anime jobs,
 * bridging graph stage transitions and Threlte frame progress directly to job events.
 */
export async function runAnimeV4Workflow(ctx: {
  job: AnimeJobRecord;
  jobDir: string;
  spec: StorySpecV4;
  renderRunner: (
    spec: StorySpecV4,
    outDir: string,
    opts: {
      computeMode: string;
      width: number;
      height: number;
      onProgress: (prog: { percent: number; phase?: string; frameIndex?: number; totalFrames?: number }) => void;
    }
  ) => Promise<AnimeRenderRunnerResult>;
  onEmitEvent: (eventData: AnyRec, closeAfter?: boolean) => void;
}): Promise<{ result: AnimeRenderRunnerResult; deliveryStatus: string; stages: string[] }> {
  const captured: { renderResult: AnimeRenderRunnerResult | null } = { renderResult: null };
  const stages: string[] = [];

  const app = videoV4Graph.buildYamanakaVideoV4Graph({
    checkpointDir: path.join(ctx.jobDir, 'graph_checkpoints'),
    discoverAssets: async () => ({}),
    masterAudio: async (st: AnyRec) => ({
      masterAudioPath: (st.masterAudioPath as string | null) || (ctx.spec.audioMixPath as string | null) || null
    }),
    renderVisual: async (st: AnyRec) => {
      const activeSpec = (st.storySpec as StorySpecV4) || ctx.spec;
      const rendered = await ctx.renderRunner(activeSpec, ctx.jobDir, {
        computeMode: ctx.job.computeMode,
        width: ctx.job.width,
        height: ctx.job.height,
        onProgress: (prog) => {
          ctx.job.progress = prog.percent;
          ctx.onEmitEvent({
            event: 'render_progress',
            job_id: ctx.job.job_id,
            status: 'rendering',
            phase: prog.phase,
            frameIndex: prog.frameIndex,
            totalFrames: prog.totalFrames,
            percent: prog.percent,
            computeMode: ctx.job.computeMode,
            effectiveMode: ctx.job.effectiveMode,
            backend: ctx.job.backend,
            encoder: ctx.job.encoder,
            timestamp: new Date().toISOString()
          });
        }
      });
      if (!rendered?.videoPath || !fs.existsSync(rendered.videoPath)) {
        throw new Error('Anime renderer completed without writing an output MP4 file');
      }
      captured.renderResult = rendered;
      return {
        renderedVideoPath: rendered.videoPath,
        contactFrames: Array.isArray(rendered.contactFrames) ? rendered.contactFrames : [],
        computeBackend: rendered.compute?.backend || ctx.job.backend
      };
    },
    onStage: async (stage: string, st: AnyRec) => {
      stages.push(stage);
      const isQaStage = stage === 'inojin_qa_review';
      const outputValid = Boolean(captured.renderResult?.videoPath && fs.existsSync(captured.renderResult.videoPath));
      ctx.onEmitEvent({
        event: 'graph_stage',
        job_id: ctx.job.job_id,
        stage,
        status: 'rendering',
        deliveryStatus: st.deliveryStatus,
        ...(isQaStage ? { qaPassed: outputValid } : {}),
        timestamp: new Date().toISOString()
      });
      return isQaStage ? { qaPassed: outputValid } : {};
    }
  });

  const rawSound = typeof ctx.spec.soundLanguage === 'string' ? ctx.spec.soundLanguage : 'ja';
  const rawSub = typeof ctx.spec.translateTo === 'string' ? ctx.spec.translateTo : 'id';
  const hasSourceImages = Array.isArray(ctx.spec.sourceImages) && ctx.spec.sourceImages.length > 0;
  const finalState = await app.invoke(
    {
      threadId: ctx.job.job_id,
      prompt: ctx.job.prompt,
      storySpec: ctx.spec,
      soundLanguage: VALID_V4_SOUND.has(rawSound) ? rawSound : 'ja',
      translateTo: VALID_V4_SUBTITLE.has(rawSub) ? rawSub : 'id',
      skipImagePrep: !hasSourceImages
    },
    { configurable: { thread_id: ctx.job.job_id } }
  );

  const finalRender = captured.renderResult;
  if (finalState?.errorClass || !finalState?.qaPassed || !finalRender?.videoPath || !fs.existsSync(finalRender.videoPath)) {
    const problems = Array.isArray(finalState?.storyValidation?.problems) ? finalState.storyValidation.problems.join('; ') : '';
    throw new Error(problems || String(finalState?.errorClass || 'Anime renderer completed without writing an output MP4 file'));
  }

  return {
    result: finalRender,
    deliveryStatus: String(finalState.deliveryStatus || 'delivered_pending_human_signoff'),
    stages
  };
}

export function serializeJobSummary(job: AnimeJobRecord): AnyRec {
  return {
    job_id: job.job_id,
    status: job.status,
    title: job.title,
    prompt: job.prompt,
    computeMode: job.computeMode,
    effectiveMode: job.effectiveMode,
    backend: job.backend,
    encoder: job.encoder,
    autoFallbackApplied: job.autoFallbackApplied,
    fallbackReason: job.fallbackReason,
    width: job.width,
    height: job.height,
    fps: job.fps,
    totalFrames: job.totalFrames,
    progress: job.progress,
    video_url: job.video_url,
    stream_url: job.stream_url,
    error: job.error,
    created_at: job.created_at,
    updated_at: job.updated_at,
    completed_at: job.completed_at
  };
}

export function resolveSafeJobDir(jobId: string): { root: string; jobDir: string } | null {
  if (!JOB_ID_RE.test(jobId)) return null;
  const root = path.resolve(resolveStudioAnimeRoot());
  const jobDir = path.resolve(root, jobId);
  if (!jobDir.startsWith(root + path.sep)) return null;
  return { root, jobDir };
}

export function persistJobMetadata(jobDir: string, job: AnimeJobRecord): void {
  try {
    fs.mkdirSync(jobDir, { recursive: true });
    const target = path.join(jobDir, 'job.json');
    const tmp = path.join(jobDir, `job.json.tmp.${process.pid}`);
    fs.writeFileSync(tmp, JSON.stringify(job, null, 2), 'utf8');
    fs.renameSync(tmp, target);
  } catch (err) {
    swallow(err, 'yamanaka_studio#persistJobMetadata', { fatal: true });
  }
}

export function readJobFromDisk(jobId: string): AnimeJobRecord | null {
  const dirs = resolveSafeJobDir(jobId);
  if (!dirs) return null;
  const metaPath = path.join(dirs.jobDir, 'job.json');
  if (!fs.existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as AnimeJobRecord;
    return parsed && parsed.job_id === jobId ? parsed : null;
  } catch (err) {
    swallow(err, 'yamanaka_studio#readJobFromDisk');
    return null;
  }
}

export function parseRangeHeader(rawRange: string | undefined, fileSize: number): { start: number; end: number } | null {
  if (!rawRange) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rawRange.trim());
  if (!match || (!match[1] && !match[2])) return null;
  let start: number;
  let end: number;
  if (!match[1]) {
    const suffixLen = Number(match[2]);
    if (!Number.isInteger(suffixLen) || suffixLen <= 0) return null;
    start = Math.max(0, fileSize - suffixLen);
    end = fileSize - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(fileSize - 1, Number(match[2])) : fileSize - 1;
  }
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= fileSize) {
    return null;
  }
  return { start, end };
}
