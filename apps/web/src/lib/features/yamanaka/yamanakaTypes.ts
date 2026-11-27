/**
 * Pure TypeScript types, catalog constants, and StorySpecV4 storyboard panel derivation
 * for Yamanaka Creative Studio (zero Svelte runtime dependencies; directly testable in Node).
 */
import type { ClientRenderMode } from '#lib/features/studio3d/renderCapabilities.ts';
import type { EpisodeSpec } from '#lib/features/studio3d/threlteEpisodeDirector.ts';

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
}

export interface StoryboardGeneratePayload {
  prompt: string;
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
}

export interface StoryboardGenerateResponse {
  success: boolean;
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
  { id: 'village_bridge', label: 'Village Bridge' },
  { id: 'river_meadow', label: 'River Meadow' },
  { id: 'forest_glade', label: 'Forest Glade' },
  { id: 'sky_tower', label: 'Rainy Sky Tower' },
  { id: 'study_room', label: 'Study Room' },
  { id: 'desert_dunes', label: 'Desert Dunes' }
] as const;

export const SCENE_TYPE_OPTIONS = [
  { id: 'dialogue', label: 'Dialogue' },
  { id: 'slice_of_life', label: 'Slice of Life' },
  { id: 'drama', label: 'Drama' },
  { id: 'study', label: 'Study / Indoor' },
  { id: 'ambient', label: 'Ambient' },
  { id: 'action', label: 'Action' }
] as const;

export const LIGHTING_OPTIONS = [
  { id: 'anime-cel', label: 'Anime Cel' },
  { id: 'studio', label: 'Studio Neutral' },
  { id: 'sunset', label: 'Golden Sunset' },
  { id: 'cyberpunk', label: 'Midnight Neon' }
] as const;

export const VFX_THEME_OPTIONS = [
  { id: 'none', label: 'None (Clean)' },
  { id: 'ambient', label: 'Ambient Drift' },
  { id: 'dust_motes', label: 'Sunlit Dust Motes' },
  { id: 'petals', label: 'Sakura Petals' },
  { id: 'rain', label: 'Rain Streaks' },
  { id: 'embers', label: 'Rising Embers' },
  { id: 'runic', label: 'Runic Seals' }
] as const;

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

export function derivePanelsFromSpec(spec: EpisodeSpec & Record<string, unknown>): StoryboardPanelItem[] {
  const fps = Math.max(1, Number(spec?.fps) || 24);
  const rawShots = Array.isArray(spec?.shots) ? spec.shots : [];
  const rawCues = Array.isArray(spec?.cues) ? spec.cues : [];
  const rawChars = Array.isArray(spec?.characters) ? spec.characters : [];
  const defaultActors = rawChars
    .map((entry) => (typeof entry === 'string' ? entry : String(entry?.name || entry?.id || '')))
    .filter(Boolean);

  return rawShots.map((shot, index) => {
    const startFrame = typeof shot.a === 'number'
      ? shot.a
      : Math.round((Number(shot.startSec) || 0) * fps);
    const endFrame = typeof shot.b === 'number'
      ? shot.b
      : Math.max(startFrame + fps, Math.round((Number(shot.endSec) || (startFrame / fps + 2)) * fps));
    const startSec = Number((startFrame / fps).toFixed(2));
    const endSec = Number((endFrame / fps).toFixed(2));
    const matchingCue = rawCues.find((cue) => {
      const cStart = Number(cue?.start ?? 0);
      const cEnd = Number(cue?.end ?? cStart);
      return cStart <= endSec && cEnd >= startSec;
    });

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
      subtitleText: String(matchingCue?.text || matchingCue?.subtitle || ''),
      speaker: String(matchingCue?.speaker || ''),
      cameraHint: `Frames ${startFrame}-${endFrame} (${(endSec - startSec).toFixed(1)}s)`,
      actors: defaultActors
    };
  });
}
