/**
 * Pure TypeScript types, catalog constants, and AnimeStorySpec storyboard panel derivation
 * for Yamanaka Creative Studio (zero Svelte runtime dependencies; directly testable in Node).
 */
import type {
  NineRouterHealthStatus,
  StudioModelEntry
} from '#lib/features/studio3d/modelSelectionGuard.ts';
import type { ClientRenderMode } from '#lib/features/studio3d/renderCapabilities.ts';
import type { EpisodeSpec } from '#lib/features/studio3d/threlteEpisodeDirector.ts';
import {
  isGenericActorIdentifier,
  isStockFillerLine,
  normalizeSubtitleCues,
  resolveCharacterDisplayList,
  resolveSpeakerLabel
} from '#lib/features/studio3d/threlteEpisodeAssets.ts';

import {
  resolveAudioPayloadFields,
  type YamanakaAudioEngine,
  type YamanakaAudioLanguage,
  type YamanakaDubLanguage
} from './yamanakaAudioOptions.ts';

export * from './yamanakaAudioOptions.ts';

export type SimpleQualityMode = 'auto' | 'high';
export type YamanakaStageMode = 'sprite' | 'art';

export interface YamanakaSceneLayers {
  bg?: string;
  mid?: string;
  hero?: string;
  fg?: string;
}

export interface YamanakaPresetConfig {
  id: 'product_shot' | 'character' | 'room' | 'logo_3d' | 'cinematic';
  label: string;
  description: string;
  defaultMode: '2d' | '3d';
  quality_preset: 'low' | 'normal' | 'high' | 'ultra';
  target_polycount: number;
  texture_resolution: number;
  compute: 'auto' | 'cpu' | 'gpu';
  archetype: string;
  profile: string;
  enable_pbr: boolean;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
}

export interface YamanakaPresetsResponse {
  success: boolean;
  presets: YamanakaPresetConfig[];
}

export interface YamanakaHardwareSummary {
  hasGpu: boolean;
  hasIgpu: boolean;
  primaryBackend: string;
  detectedBackends: string[];
  gpuName: string | null;
  igpuName: string | null;
  recommendedMode: 'gpu' | 'igpu' | 'cpu';
  renderModesSupported: Array<'gpu' | 'igpu' | 'cpu'>;
  details?: Record<string, unknown>;
}

export interface YamanakaRenderConfigSummary {
  requestedMode: string;
  effectiveMode: 'gpu' | 'igpu' | 'cpu';
  backend: string;
  encoder: string;
  autoFallbackApplied: boolean;
  fallbackReason: string | null;
}

export interface YamanakaCapabilitiesResponse {
  success: boolean;
  hardware: YamanakaHardwareSummary;
  compute_modes: ClientRenderMode[];
  render_configs?: Record<string, YamanakaRenderConfigSummary>;
  ffmpeg_available: boolean;
  chromium_available: boolean;
  biomes?: string[];
  scene_types?: string[];
  lighting_presets?: string[];
  vfx_themes?: string[];
}

export interface StoryboardPanelItem {
  shotId: number | string;
  name: string;
  startFrame: number;
  endFrame: number;
  startSec: number;
  endSec: number;
  light: string;
  sceneType: string;
  vfxTheme: string;
  subtitleText: string;
  speaker: string;
  cameraHint: string;
  actors: string[];
  biome?: string;
  cameraAngle?: string;
  actionBeat?: string;
  pose?: string;
  expression?: string;
  svg?: string;
  layers?: YamanakaSceneLayers;
  stage?: YamanakaStageMode;
  caption?: string;
}

export interface YamanakaSourceImage {
  id: string;
  filename: string;
  label: string;
  format: 'png' | 'jpg' | 'webp';
  size_bytes: number;
  url: string;
}

export interface Yamanaka2DModelOption extends StudioModelEntry {
  id: string;
  model_name?: string;
  raw_id?: string;
  bridge?: string;
  owned_by?: string;
  source?: string;
  group?: string;
  capabilities?: unknown;
}

export interface Yamanaka2DModelsResponse {
  success: boolean;
  default_model?: string;
  client_default_model?: string | null;
  preferred_models?: string[];
  nine_router?: NineRouterHealthStatus;
  models: Yamanaka2DModelOption[];
  groups?: {
    nine_router?: Yamanaka2DModelOption[];
    client_agents?: Yamanaka2DModelOption[];
    bridges?: Yamanaka2DModelOption[];
  };
}

export interface YamanakaSourceUploadResponse {
  success: boolean;
  count: number;
  max_images: number;
  images: YamanakaSourceImage[];
}

export const YAMANAKA_2D_MODEL_FALLBACKS: readonly Yamanaka2DModelOption[] = [];

export interface StoryboardGeneratePayload {
  prompt: string;
  preset?: YamanakaPresetConfig['id'];
  mode?: YamanakaPresetConfig['defaultMode'];
  model?: string;
  sourceImages?: Array<{ id?: string; url: string; label?: string }>;
  title?: string;
  durationSeconds?: number;
  fps?: number;
  shotCount?: number;
  biome?: string;
  sceneType?: string;
  lightingPreset?: string;
  vfxTheme?: string;
  soundLanguage?: string;
  translateTo?: string;
  audioLanguage?: YamanakaAudioLanguage;
  dubLanguage?: YamanakaDubLanguage;
  voiceMap?: Record<string, string>;
  audioEngine?: YamanakaAudioEngine;
  stage?: YamanakaStageMode;
  requireLlmArt?: boolean;
  synthesizeArt?: boolean;
}

export interface StoryboardGenerateResponse {
  success: boolean;
  preset?: YamanakaPresetConfig['id'] | null;
  mode?: YamanakaPresetConfig['defaultMode'];
  stage?: YamanakaStageMode;
  model?: string;
  model_used?: string | null;
  art_source?: 'llm_svg' | 'uploaded_source' | 'deterministic_fallback';
  llm_warning?: string;
  spec: EpisodeSpec & Record<string, unknown>;
  validation?: { ok: boolean; errors?: string[] };
  panels: StoryboardPanelItem[];
}

export interface AnimeGeneratePayload extends Omit<StoryboardGeneratePayload, 'prompt'> {
  prompt?: string;
  storySpec?: EpisodeSpec & Record<string, unknown>;
  computeMode?: ClientRenderMode;
  width?: number;
  height?: number;
}

export interface AnimeRenderJobSummary {
  job_id: string;
  status: 'queued' | 'compiling' | 'rendering' | 'running' | 'completed' | 'failed';
  title?: string;
  prompt?: string | null;
  computeMode?: string;
  effectiveMode?: string;
  compute_mode?: string;
  effective_mode?: string;
  backend?: string;
  encoder?: string;
  progress?: number;
  stage?: string;
  video_url?: string | null;
  mix_url?: string | null;
  audio_url?: string | null;
  dub_audio_url?: string | null;
  stream_url?: string;
  error?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface AnimeGenerateResponse {
  success: boolean;
  job_id: string;
  stream_url: string;
  video_url: string;
  story_spec: EpisodeSpec & Record<string, unknown>;
  render_config: YamanakaRenderConfigSummary;
}

export const BIOME_OPTIONS = [
  { id: '', label: 'Auto (Prompt-Driven)' },
  { id: 'village_bridge', label: 'Village Bridge' },
  { id: 'river_meadow', label: 'River Meadow' },
  { id: 'forest_glade', label: 'Forest Glade' },
  { id: 'sky_tower', label: 'Rainy Sky Tower' },
  { id: 'study_room', label: 'Study Room' },
  { id: 'desert_dunes', label: 'Desert Dunes' }
] as const;

export const SCENE_TYPE_OPTIONS = [
  { id: '', label: 'Auto (Prompt-Driven)' },
  { id: 'dialogue', label: 'Dialogue' },
  { id: 'slice_of_life', label: 'Slice of Life' },
  { id: 'drama', label: 'Drama' },
  { id: 'study', label: 'Study / Indoor' },
  { id: 'ambient', label: 'Ambient' },
  { id: 'action', label: 'Action' }
] as const;

export const LIGHTING_OPTIONS = [
  { id: '', label: 'Auto (Prompt-Driven)' },
  { id: 'anime-cel', label: 'Anime Cel' },
  { id: 'studio', label: 'Studio Neutral' },
  { id: 'sunset', label: 'Golden Sunset' },
  { id: 'cyberpunk', label: 'Midnight Neon' }
] as const;

export const VFX_THEME_OPTIONS = [
  { id: '', label: 'Auto (Prompt-Driven)' },
  { id: 'none', label: 'None (Clean)' },
  { id: 'ambient', label: 'Ambient Drift' },
  { id: 'dust_motes', label: 'Sunlit Dust Motes' },
  { id: 'petals', label: 'Sakura Petals' },
  { id: 'rain', label: 'Rain Streaks' },
  { id: 'embers', label: 'Rising Embers' },
  { id: 'runic', label: 'Runic Seals' }
] as const;

export function isAutoStyleValue(raw: string | null | undefined): boolean {
  const clean = String(raw || '').trim().toLowerCase();
  return !clean || clean === 'auto';
}

export function resolveOptionalStyleOverrides(overrides: {
  biome?: string | null;
  sceneType?: string | null;
  lightingPreset?: string | null;
  vfxTheme?: string | null;
}): { biome?: string; sceneType?: string; lightingPreset?: string; vfxTheme?: string } {
  return {
    ...(!isAutoStyleValue(overrides.biome) ? { biome: String(overrides.biome).trim() } : {}),
    ...(!isAutoStyleValue(overrides.sceneType) ? { sceneType: String(overrides.sceneType).trim() } : {}),
    ...(!isAutoStyleValue(overrides.lightingPreset) ? { lightingPreset: String(overrides.lightingPreset).trim() } : {}),
    ...(!isAutoStyleValue(overrides.vfxTheme) ? { vfxTheme: String(overrides.vfxTheme).trim() } : {})
  };
}

export const ANIME_RESOLUTION_PRESETS = [
  { id: '640x360', label: '640 x 360 (CPU Fast)', width: 640, height: 360 },
  { id: '960x540', label: '960 x 540 (iGPU Balanced)', width: 960, height: 540 },
  { id: '1280x720', label: '1280 x 720 (HD 720p)', width: 1280, height: 720 }
] as const;

export const SAMPLE_STORY_BRIEFS = [
  {
    label: 'Sunset Bridge Dialogue',
    title: 'Lanterns Over the Wooden Bridge',
    biome: 'village_bridge',
    sceneType: 'dialogue',
    lightingPreset: 'sunset',
    vfxTheme: 'petals',
    prompt: 'Two village couriers pause on a cedar bridge at sunset while cherry petals drift across the water. They compare maps before nightfall.'
  },
  {
    label: 'Quiet Study Room',
    title: 'Afternoon Scroll Archive',
    biome: 'study_room',
    sceneType: 'study',
    lightingPreset: 'studio',
    vfxTheme: 'dust_motes',
    prompt: 'A quiet wooden study room illuminated by late afternoon window light with dust motes floating above open scrolls and ink brushes.'
  },
  {
    label: 'Rainy Rooftop Watch',
    title: 'Midnight Rain Over the Tower',
    biome: 'sky_tower',
    sceneType: 'drama',
    lightingPreset: 'cyberpunk',
    vfxTheme: 'rain',
    prompt: 'A lone lookout stands on a rain-soaked city rooftop under neon reflections as distant storm clouds gather above the skyline.'
  }
] as const;

export function normalizeSimpleQuality(rawQuality: unknown): SimpleQualityMode {
  return rawQuality === 'high' || rawQuality === 'auto' ? rawQuality : 'auto';
}

export const YAMANAKA_PRESET_FALLBACKS: readonly YamanakaPresetConfig[] = [
  {
    id: 'product_shot',
    label: 'Product Shot',
    description: 'Clean studio close-up for everyday items and showcase visuals.',
    defaultMode: '3d',
    quality_preset: 'high',
    target_polycount: 35000,
    texture_resolution: 2048,
    compute: 'auto',
    archetype: 'game-prop',
    profile: 'production_pbr',
    enable_pbr: true,
    width: 1280,
    height: 720,
    fps: 24,
    durationSec: 4
  },
  {
    id: 'character',
    label: 'Character',
    description: 'Expressive hero portrait or protagonist scene with clear silhouettes.',
    defaultMode: '3d',
    quality_preset: 'high',
    target_polycount: 35000,
    texture_resolution: 2048,
    compute: 'auto',
    archetype: 'game-character',
    profile: 'premium_stylized',
    enable_pbr: true,
    width: 1080,
    height: 1080,
    fps: 24,
    durationSec: 4
  },
  {
    id: 'room',
    label: 'Room',
    description: 'Cozy indoor space with balanced furniture proportions and warm lighting.',
    defaultMode: '3d',
    quality_preset: 'normal',
    target_polycount: 24000,
    texture_resolution: 2048,
    compute: 'auto',
    archetype: 'game-environment',
    profile: 'realistic',
    enable_pbr: true,
    width: 1280,
    height: 720,
    fps: 24,
    durationSec: 5
  },
  {
    id: 'logo_3d',
    label: '3D Logo',
    description: 'Bold emblem or title reveal designed for clean brand presentation.',
    defaultMode: '3d',
    quality_preset: 'high',
    target_polycount: 25000,
    texture_resolution: 2048,
    compute: 'auto',
    archetype: 'game-prop',
    profile: 'production_pbr',
    enable_pbr: true,
    width: 1280,
    height: 720,
    fps: 24,
    durationSec: 4
  },
  {
    id: 'cinematic',
    label: 'Cinematic',
    description: 'Widescreen animated clip with smooth motion and atmospheric mood.',
    defaultMode: '2d',
    quality_preset: 'ultra',
    target_polycount: 85000,
    texture_resolution: 4096,
    compute: 'auto',
    archetype: 'game-environment',
    profile: 'realistic',
    enable_pbr: true,
    width: 1920,
    height: 1080,
    fps: 30,
    durationSec: 6
  }
];

export interface SimplePresetCopy {
  summary: string;
  tag: string;
  starterPrompt: string;
  biome: string;
  sceneType: string;
  lightingPreset: string;
  vfxTheme: string;
}

export const SIMPLE_PRESET_COPY: Readonly<Record<YamanakaPresetConfig['id'], SimplePresetCopy>> = {
  product_shot: {
    summary: 'Show off an item up close with clean studio light and crisp framing.',
    tag: 'Item Focus',
    starterPrompt: 'Minimalist matte ceramic mug on a warm wooden desk in bright studio light',
    biome: 'study_room',
    sceneType: 'study',
    lightingPreset: 'studio',
    vfxTheme: 'dust_motes'
  },
  character: {
    summary: 'Bring a hero, mascot, or protagonist to life with warm character lighting.',
    tag: 'Hero & Mascot',
    starterPrompt: 'Young village courier smiling on a wooden bridge as cherry petals drift past',
    biome: 'village_bridge',
    sceneType: 'dialogue',
    lightingPreset: 'anime-cel',
    vfxTheme: 'petals'
  },
  room: {
    summary: 'Create a cozy interior room scene with inviting sunlight and depth.',
    tag: 'Interior Space',
    starterPrompt: 'Quiet sunlit workshop room with wooden shelves, potted plants, and soft afternoon light',
    biome: 'study_room',
    sceneType: 'study',
    lightingPreset: 'sunset',
    vfxTheme: 'dust_motes'
  },
  logo_3d: {
    summary: 'Turn an emblem, badge, or brand title into an eye-catching showcase.',
    tag: 'Brand Mark',
    starterPrompt: 'Glowing golden fox crest emblem rotating smoothly against dark evening clouds',
    biome: 'sky_tower',
    sceneType: 'drama',
    lightingPreset: 'studio',
    vfxTheme: 'ambient'
  },
  cinematic: {
    summary: 'Direct a widescreen animated moment with sweeping camera movement.',
    tag: 'Widescreen Story',
    starterPrompt: 'Warm lantern light reflecting on rain-swept rooftops overlooking a peaceful skyline',
    biome: 'sky_tower',
    sceneType: 'drama',
    lightingPreset: 'cyberpunk',
    vfxTheme: 'rain'
  }
};

export const YAMANAKA_MAX_SOURCE_IMAGES = 40;
export const YAMANAKA_MAX_SOURCE_IMAGE_BYTES = 5 * 1024 * 1024;
export const YAMANAKA_MAX_SHOT_COUNT = 40;
export const YAMANAKA_MAX_STUDIO_DURATION_SECONDS = 180;

const SOURCE_IMAGE_EXT_MIMES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp'
};

export function resolveSourceImageMimeType(file: { name?: string; type?: string }): string | null {
  const rawType = String(file?.type || '').trim().toLowerCase();
  if (rawType === 'image/jpg') return 'image/jpeg';
  if (/^image\/(png|jpeg|webp)$/.test(rawType)) return rawType;
  if (!rawType || rawType === 'application/octet-stream') {
    const extMatch = String(file?.name || '').trim().toLowerCase().match(/\.([a-z0-9]+)$/);
    if (extMatch && SOURCE_IMAGE_EXT_MIMES[extMatch[1]]) return SOURCE_IMAGE_EXT_MIMES[extMatch[1]];
  }
  return null;
}

export function validateSourceImageFile(
  file: { name?: string; type?: string; size: number },
  maxBytes = YAMANAKA_MAX_SOURCE_IMAGE_BYTES
): { ok: true; mimeType: string } | { ok: false; error: string } {
  const label = String(file?.name || 'image').trim() || 'image';
  const mimeType = resolveSourceImageMimeType(file);
  if (!mimeType) return { ok: false, error: `Unsupported file "${label}": use PNG, JPEG, or WebP images.` };
  if (!Number.isFinite(file.size) || file.size <= 0) return { ok: false, error: `File "${label}" is empty.` };
  if (file.size > maxBytes) {
    return { ok: false, error: `File "${label}" exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB per-image limit.` };
  }
  return { ok: true, mimeType };
}

export function normalizeSourceImageDataUrl(rawDataUrl: string, fallbackMime: string): string {
  const trimmed = String(rawDataUrl || '').trim();
  if (!trimmed) return '';
  if (/^data:image\/(png|jpeg|webp);base64,/i.test(trimmed)) return trimmed;
  const idx = trimmed.indexOf(';base64,');
  const payload = idx >= 0 ? trimmed.slice(idx + ';base64,'.length) : trimmed;
  return `data:${fallbackMime};base64,${payload}`;
}

export function resolveSimplePresetMeta(preset: YamanakaPresetConfig): SimplePresetCopy {
  return SIMPLE_PRESET_COPY[preset.id] || SIMPLE_PRESET_COPY.cinematic;
}

export function buildPresetQuickPayload(
  preset: YamanakaPresetConfig,
  prompt: string,
  quality: SimpleQualityMode,
  computeMode: ClientRenderMode,
  options: {
    model?: string;
    sourceImages?: YamanakaSourceImage[];
    shotCount?: number;
    stage?: YamanakaStageMode;
    audioLanguage?: YamanakaAudioLanguage;
    dubLanguage?: YamanakaDubLanguage;
    voiceMap?: Record<string, string>;
    audioEngine?: YamanakaAudioEngine;
  } = {}
): StoryboardGeneratePayload & AnimeGeneratePayload {
  const copy = resolveSimplePresetMeta(preset);
  const isHigh = quality === 'high';
  const srcImgs = Array.isArray(options.sourceImages) ? options.sourceImages : [];
  const shotCount = srcImgs.length >= 2
    ? Math.max(2, Math.min(YAMANAKA_MAX_SHOT_COUNT, srcImgs.length))
    : Math.max(2, Math.min(YAMANAKA_MAX_SHOT_COUNT, Math.round(Number(options.shotCount) || 4)));
  const baseDuration = Math.max(4, Math.min(YAMANAKA_MAX_STUDIO_DURATION_SECONDS, preset.durationSec || 4));
  const durationSeconds = Math.max(
    baseDuration,
    Math.min(YAMANAKA_MAX_STUDIO_DURATION_SECONDS, shotCount * 2)
  );
  const audioFields = resolveAudioPayloadFields(options);
  const cleanPrompt = prompt.trim();
  const isStarter = cleanPrompt === copy.starterPrompt;
  return {
    prompt: cleanPrompt,
    preset: preset.id,
    mode: '2d',
    shotCount,
    requireLlmArt: srcImgs.length === 0,
    ...(options.stage ? { stage: options.stage } : {}),
    ...(options.model ? { model: options.model } : {}),
    ...(srcImgs.length > 0
      ? { sourceImages: srcImgs.map((img) => ({ id: img.id, url: img.url, label: img.label })) }
      : {}),
    ...audioFields,
    computeMode,
    ...(isStarter ? { biome: copy.biome, sceneType: copy.sceneType, lightingPreset: copy.lightingPreset, vfxTheme: copy.vfxTheme } : {}),
    fps: isHigh ? Math.max(24, preset.fps || 24) : Math.min(24, preset.fps || 24),
    durationSeconds,
    width: isHigh ? Math.max(1280, preset.width || 1280) : 640,
    height: isHigh ? Math.max(720, preset.height || 720) : 360
  };
}

export function derivePanelsFromSpec(spec: EpisodeSpec & Record<string, unknown>): StoryboardPanelItem[] {
  const fps = Math.max(1, Number(spec?.fps) || 24);
  const rawShots = Array.isArray(spec?.shots) ? spec.shots : [];
  const rawCues = Array.isArray(spec?.cues) ? spec.cues : (Array.isArray(spec?.subtitleCues) ? spec.subtitleCues : []);
  const promptText = String(spec?.prompt || spec?.title || '');
  const charInfo = resolveCharacterDisplayList(spec?.characters, promptText);
  const llmScenes = Array.isArray((spec?.llmArtwork as Record<string, unknown> | undefined)?.scenes)
    ? ((spec.llmArtwork as Record<string, unknown>).scenes as Array<Record<string, unknown>>)
    : [];
  const timedShots = rawShots.map((shot) => {
    const startFrame = typeof shot.a === 'number'
      ? shot.a
      : Math.round((Number(shot.startSec) || 0) * fps);
    const endFrame = typeof shot.b === 'number'
      ? shot.b
      : Math.max(startFrame + fps, Math.round((Number(shot.endSec) || (startFrame / fps + 2)) * fps));
    return {
      shot,
      startFrame,
      endFrame,
      startSec: Number((startFrame / fps).toFixed(2)),
      endSec: Number((endFrame / fps).toFixed(2)),
      description: shot.description,
      caption: shot.caption,
      dialogue: shot.dialogue
    };
  });
  const subOpts = {
    characterMap: charInfo.map,
    fallbackCast: charInfo.names,
    prompt: promptText,
    llmScenes,
    shots: timedShots
  };
  const normalizedCues = normalizeSubtitleCues(rawCues, fps, subOpts);

  return timedShots.map(({ shot, startFrame, endFrame, startSec, endSec }, index) => {
    const llmScene = llmScenes[index];
    const matchingCue = normalizedCues.find(
      (cue) => (cue.startSec < endSec && cue.endSec > startSec)
        || (cue.startSec === startSec && cue.endSec === startSec)
    );

    const rawSceneDialogue = typeof llmScene?.dialogue === 'string' && !isStockFillerLine(llmScene.dialogue)
      ? llmScene.dialogue.trim()
      : '';
    const subtitleText = matchingCue?.text || rawSceneDialogue;
    const speaker = matchingCue?.speaker
      || (subtitleText ? (resolveSpeakerLabel(llmScene?.speaker, llmScene?.speakerName, subOpts, index) || '') : '');
    const rawCaption = [shot.description, shot.caption, llmScene?.caption, llmScene?.description]
      .find((cand) => typeof cand === 'string' && cand.trim() && !isStockFillerLine(cand));

    return {
      shotId: shot.id ?? index + 1,
      name: String(shot.name || `Shot ${index + 1}`),
      startFrame,
      endFrame,
      startSec,
      endSec,
      light: String(shot.light || shot.lightingPreset || spec.lightingPreset || 'anime-cel'),
      sceneType: String(shot.sceneType || spec.sceneType || 'dialogue'),
      vfxTheme: String(shot.vfxTheme || spec.vfxTheme || 'ambient'),
      subtitleText,
      speaker,
      caption: typeof rawCaption === 'string' ? rawCaption.trim() : undefined,
      cameraHint: typeof shot.cameraAngle === 'string' && shot.cameraAngle.trim()
        ? `${shot.cameraAngle.trim()} (${(endSec - startSec).toFixed(1)}s)`
        : `Frames ${startFrame}-${endFrame} (${(endSec - startSec).toFixed(1)}s)`,
      actors: charInfo.names,
      ...(typeof (shot.biome || spec.biome) === 'string' ? { biome: String(shot.biome || spec.biome) } : {}),
      ...(typeof (shot.cameraAngle ?? llmScene?.cameraAngle) === 'string' ? { cameraAngle: String(shot.cameraAngle ?? llmScene?.cameraAngle) } : {}),
      ...(typeof (shot.actionBeat ?? llmScene?.actionBeat) === 'string' ? { actionBeat: String(shot.actionBeat ?? llmScene?.actionBeat) } : {}),
      ...(typeof (shot.pose ?? llmScene?.pose) === 'string' ? { pose: String(shot.pose ?? llmScene?.pose) } : {}),
      ...(typeof (shot.expression ?? llmScene?.expression) === 'string' ? { expression: String(shot.expression ?? llmScene?.expression) } : {}),
      ...(typeof llmScene?.svg === 'string' && llmScene.svg.trim().startsWith('<svg') ? { svg: llmScene.svg.trim() } : {}),
      ...(llmScene?.layers && typeof llmScene.layers === 'object' ? { layers: llmScene.layers as YamanakaSceneLayers } : {})
    };
  });
}

export function normalizeCompiledPanels(
  rawPanels: StoryboardPanelItem[] | undefined | null,
  spec: EpisodeSpec & Record<string, unknown>
): StoryboardPanelItem[] {
  const derived = derivePanelsFromSpec(spec);
  if (!Array.isArray(rawPanels) || rawPanels.length === 0) return derived;
  const charInfo = resolveCharacterDisplayList(spec?.characters, String(spec?.prompt || spec?.title || ''));
  const speakerOpts = { characterMap: charInfo.map, fallbackCast: charInfo.names };
  return rawPanels.map((panel, index) => {
    const ref = derived[index];
    const cleanSubtitle = !panel.subtitleText || isStockFillerLine(panel.subtitleText)
      ? (ref?.subtitleText || '')
      : panel.subtitleText;
    const cleanSpeaker = isGenericActorIdentifier(panel.speaker)
      ? (resolveSpeakerLabel(panel.speaker, undefined, speakerOpts, index) || ref?.speaker || '')
      : panel.speaker;
    const cleanCaption = panel.caption && !isStockFillerLine(panel.caption)
      ? panel.caption
      : ref?.caption;
    return {
      ...panel,
      speaker: cleanSpeaker,
      subtitleText: cleanSubtitle,
      ...(cleanCaption ? { caption: cleanCaption } : {}),
      ...(ref?.actors?.length ? { actors: ref.actors } : {})
    };
  });
}
