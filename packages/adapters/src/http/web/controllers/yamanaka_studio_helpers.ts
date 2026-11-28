'use strict';

/**
 * Shared validation, storyboard panel projection, job persistence, and path-confined
 * range helpers for Yamanaka Studio HTTP routes.
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { swallow } from '@konoha/kernel';
import { requireHostModule, loadOptionalHostModule } from '../../../host_bridges.js';

const threlteServer = requireHostModule<any>('mcp/three_asset/threlte_video_server');
const storageManager = requireHostModule<any>('mcp/three_asset/storage_manager');
const storySchema = requireHostModule<any>('workflow/yamanaka/video_v4/story_schema');

const { ensurePlaywrightBrowsersPath, resolveChromeExecutable } = threlteServer;
const { getOutputRoot } = storageManager;
const { LIGHTING_PRESETS, VFX_THEMES } = storySchema;

export type AnyRec = Record<string, unknown>;
export type ThrelteLightingPreset = 'studio' | 'anime-cel' | 'sunset' | 'cyberpunk';
export type VfxThemeKind = 'none' | 'ambient' | 'dust_motes' | 'petals' | 'rain' | 'embers' | 'runic';

export interface PromptToSpecOptions {
  title?: string;
  durationSeconds?: number;
  fps?: number;
  shotCount?: number;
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
  characters?: CharacterSpecV4[];
  shots?: ShotSpecV4[];
  cues?: DialogueCueV4[];
  motionCues?: MotionCueV4[];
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
    const res = spawnSync('ffmpeg', ['-version'], {
      encoding: 'utf8',
      timeout: 2000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    return !res.error && res.status === 0;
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

  return {
    ok: true,
    options: {
      title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined,
      durationSeconds: durationCheck.value,
      fps: fpsCheck.value,
      shotCount: shotCheck.value,
      biome: typeof body.biome === 'string' && body.biome.trim() ? body.biome.trim() : undefined,
      sceneType: typeof body.sceneType === 'string' && body.sceneType.trim() ? body.sceneType.trim() : undefined,
      lightingPreset: lightingPreset as ThrelteLightingPreset | undefined,
      vfxTheme: vfxTheme as VfxThemeKind | undefined,
      soundLanguage: typeof body.soundLanguage === 'string' && body.soundLanguage.trim() ? body.soundLanguage.trim() : undefined,
      translateTo: typeof body.translateTo === 'string' && body.translateTo.trim() ? body.translateTo.trim() : undefined
    }
  };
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
      subtitleText: primaryCue ? (primaryCue.subtitle || primaryCue.text || '') : '',
      speaker: primaryCue ? primaryCue.speaker : null,
      cameraHint: buildCameraHint(spec, shot.a, shot.b),
      actors
    };
  });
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
