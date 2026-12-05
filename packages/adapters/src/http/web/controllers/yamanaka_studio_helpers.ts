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
const storySchema = requireHostModule<any>('workflow/yamanaka/anime_story/story_schema');
const promptToSpec = requireHostModule<any>('workflow/yamanaka/anime_story/prompt_to_spec');

const { ensurePlaywrightBrowsersPath, resolveChromeExecutable } = threlteServer;
const { isFfmpegAvailable } = threlteRenderer;
const { getOutputRoot } = storageManager;
const {
  LIGHTING_PRESETS,
  VFX_THEMES,
  STORY_STAGES,
  AUDIO_LANGUAGES,
  DUB_LANGUAGES,
  AUDIO_ENGINES
} = storySchema;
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
  audioLanguage?: string;
  dubLanguage?: string;
  voiceMap?: Record<string, string>;
  audioEngine?: string;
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

export interface StoryCharacterSpec {
  id: string;
  name?: string;
  [key: string]: unknown;
}

export interface StoryShotSpec {
  id: string;
  name?: string;
  a: number;
  b: number;
  light?: string;
  sceneType?: string;
  vfxTheme?: string;
  [key: string]: unknown;
}

export interface StoryDialogueCue {
  start: number;
  end: number;
  subtitle?: string;
  text?: string;
  speaker?: string | null;
  [key: string]: unknown;
}

export interface StoryMotionCue {
  actor: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

export interface AnimeStorySpec {
  fps: number;
  totalFrames?: number;
  title?: string;
  stage?: StoryStageKind;
  characters?: StoryCharacterSpec[];
  shots?: StoryShotSpec[];
  cues?: StoryDialogueCue[];
  motionCues?: StoryMotionCue[];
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
  audio_url?: string | null;
  mix_url?: string | null;
  dub_audio_url?: string | null;
  audioLanguage?: string;
  dubLanguage?: string;
  audioEngine?: string;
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

function normalizeAutoOverride(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || /^(?:auto|prompt|prompt[-_\s]*driven|default)$/i.test(trimmed)) return undefined;
  return trimmed;
}

export function validateSpecCompileOptions(
  body: AnyRec
): { ok: true; options: PromptToSpecOptions } | { ok: false; error: string } {
  const durationCheck = parseOptionalBoundedInt(body.durationSeconds, 4, 180, 'durationSeconds');
  if (!durationCheck.ok) return durationCheck;
  const fpsCheck = parseOptionalBoundedInt(body.fps, 1, 120, 'fps');
  if (!fpsCheck.ok) return fpsCheck;
  const shotCheck = parseOptionalBoundedInt(body.shotCount, 1, 60, 'shotCount');
  if (!shotCheck.ok) return shotCheck;

  const lightingPreset = normalizeAutoOverride(body.lightingPreset);
  if (lightingPreset && !LIGHTING_PRESETS.includes(lightingPreset as ThrelteLightingPreset)) {
    return { ok: false, error: `Invalid lightingPreset '${lightingPreset}'` };
  }
  const vfxTheme = normalizeAutoOverride(body.vfxTheme);
  if (vfxTheme && !VFX_THEMES.includes(vfxTheme as VfxThemeKind)) {
    return { ok: false, error: `Invalid vfxTheme '${vfxTheme}'` };
  }
  const rawStage = body.stage ?? body.engine;
  const stage = typeof rawStage === 'string' && rawStage.trim() ? rawStage.trim().toLowerCase() : undefined;
  if (stage !== undefined && (!Array.isArray(STORY_STAGES) || !STORY_STAGES.includes(stage))) {
    return { ok: false, error: `Invalid stage '${stage}'` };
  }

  const rawAudioLang = body.audioLanguage ?? body.soundLanguage;
  const audioLanguage = typeof rawAudioLang === 'string' && rawAudioLang.trim()
    ? rawAudioLang.trim().toLowerCase()
    : undefined;
  if (audioLanguage !== undefined && !AUDIO_LANGUAGES.includes(audioLanguage)) {
    return { ok: false, error: `Invalid audioLanguage '${audioLanguage}'` };
  }

  const rawDubLang = body.dubLanguage ?? body.translateTo ?? body.translateAudio ?? body.subtitleLanguage;
  const dubLanguage = typeof rawDubLang === 'string' && rawDubLang.trim()
    ? rawDubLang.trim().toLowerCase()
    : undefined;
  if (dubLanguage !== undefined && !DUB_LANGUAGES.includes(dubLanguage)) {
    return { ok: false, error: `Invalid dubLanguage '${dubLanguage}'` };
  }

  const rawAudioEngine = body.audioEngine ?? body.ttsEngine;
  const audioEngine = typeof rawAudioEngine === 'string' && rawAudioEngine.trim()
    ? rawAudioEngine.trim().toLowerCase()
    : undefined;
  if (audioEngine !== undefined && !AUDIO_ENGINES.includes(audioEngine)) {
    return { ok: false, error: `Invalid audioEngine '${audioEngine}'` };
  }

  let voiceMap: Record<string, string> | undefined;
  if (body.voiceMap !== undefined && body.voiceMap !== null) {
    if (typeof body.voiceMap !== 'object' || Array.isArray(body.voiceMap)) {
      return { ok: false, error: 'voiceMap must be an object mapping speakers to voice IDs' };
    }
    const cleanMap: Record<string, string> = {};
    for (const [spk, val] of Object.entries(body.voiceMap as AnyRec)) {
      if (!spk.trim() || typeof val !== 'string' || !val.trim() || /[\r\n\0]/.test(val)) {
        return { ok: false, error: `Invalid voiceMap entry for speaker '${spk}'` };
      }
      cleanMap[spk.trim()] = val.trim();
    }
    if (Object.keys(cleanMap).length > 0) voiceMap = cleanMap;
  }

  return {
    ok: true,
    options: {
      title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined,
      durationSeconds: durationCheck.value,
      fps: fpsCheck.value,
      shotCount: shotCheck.value,
      stage: stage as StoryStageKind | undefined,
      biome: normalizeAutoOverride(body.biome),
      sceneType: normalizeAutoOverride(body.sceneType),
      lightingPreset: lightingPreset as ThrelteLightingPreset | undefined,
      vfxTheme: vfxTheme as VfxThemeKind | undefined,
      soundLanguage: audioLanguage,
      translateTo: dubLanguage,
      audioLanguage,
      dubLanguage,
      voiceMap,
      audioEngine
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

/** Merge LLM-generated storyboard characters, shot descriptions, and dialogue into AnimeStorySpec. */
export function mergeLlmStoryboardIntoSpec(
  spec: AnimeStorySpec,
  artwork: LlmStoryboardArtwork,
  explicitTitle?: string
): AnimeStorySpec {
  return applyLlmStoryboardToSpec(spec, artwork, explicitTitle) as AnimeStorySpec;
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

function buildCameraHint(spec: AnimeStorySpec, startFrame: number, endFrame: number): string {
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

export function buildStoryboardPanels(spec: AnimeStorySpec): AnyRec[] {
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
      ...(typeof shot.lightingPreset === 'string' && shot.lightingPreset ? { lightingPreset: shot.lightingPreset } : {}),
      vfxTheme: shot.vfxTheme || spec.threlteStage?.vfxTheme || 'ambient',
      ...(shot.description ? { description: shot.description } : {}),
      ...(shot.visualAction ? { visualAction: shot.visualAction } : {}),
      ...(shot.cameraAngle ? { cameraAngle: shot.cameraAngle } : {}),
      ...(shot.actionBeat ? { actionBeat: shot.actionBeat } : {}),
      ...(typeof shot.pose === 'string' && shot.pose ? { pose: shot.pose } : {}),
      subtitleText: primaryCue ? (primaryCue.subtitle || primaryCue.text || '') : '',
      speaker: primaryCue ? primaryCue.speaker : null,
      speakerName,
      cameraHint: buildCameraHint(spec, shot.a, shot.b),
      actors
    };
  });
}

export {
  type AnimeRenderRunnerResult,
  type StudioAudioMasterDeps,
  resolveContainedAnimeAudioPath,
  runAnimeStoryWorkflow,
  parseRangeHeader,
  streamMediaFile
} from './yamanaka_studio_workflow';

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
    audio_url: job.audio_url ?? null,
    mix_url: job.mix_url ?? job.audio_url ?? null,
    dub_audio_url: job.dub_audio_url ?? null,
    ...(job.audioLanguage ? { audioLanguage: job.audioLanguage } : {}),
    ...(job.dubLanguage ? { dubLanguage: job.dubLanguage } : {}),
    ...(job.audioEngine ? { audioEngine: job.audioEngine } : {}),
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
