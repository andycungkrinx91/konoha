/**
 * Curated 2D/3D creative presets for Yamanaka generation workflows.
 *
 * Maps plain-language preset identifiers onto canonical Konoha quality,
 * archetype, PBR, and compute defaults while preserving explicit user overrides.
 */

export type YamanakaMode = '2d' | '3d';
export type YamanakaPresetId = 'product_shot' | 'character' | 'room' | 'logo_3d' | 'cinematic';

export interface YamanakaPresetConfig {
  readonly id: YamanakaPresetId;
  readonly label: string;
  readonly description: string;
  readonly defaultMode: YamanakaMode;
  readonly quality_preset: 'low' | 'normal' | 'high' | 'ultra';
  readonly target_polycount: number;
  readonly texture_resolution: number;
  readonly compute: 'auto' | 'cpu' | 'gpu';
  readonly archetype: string;
  readonly profile: string;
  readonly enable_pbr: boolean;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly durationSec: number;
}

export const YAMANAKA_PRESETS: Readonly<Record<YamanakaPresetId, YamanakaPresetConfig>> = Object.freeze({
  product_shot: Object.freeze({
    id: 'product_shot',
    label: 'Product Shot',
    description: 'Studio product render with calibrated PBR materials and close-up framing.',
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
  }),
  character: Object.freeze({
    id: 'character',
    label: 'Character',
    description: 'Organic character sculpt or anime protagonist rig with expressive silhouette targets.',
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
  }),
  room: Object.freeze({
    id: 'room',
    label: 'Room',
    description: 'Interior architecture scene with furnished proportions and warm bounce light.',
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
  }),
  logo_3d: Object.freeze({
    id: 'logo_3d',
    label: '3D Logo',
    description: 'Beveled emblem or geometric typographic mark with brushed metallic PBR finish.',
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
  }),
  cinematic: Object.freeze({
    id: 'cinematic',
    label: 'Cinematic',
    description: 'Widescreen anime storyboard and 2D/3D reel with high-detail camera motion.',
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
  })
});

export const YAMANAKA_PRESET_IDS: readonly YamanakaPresetId[] = Object.freeze([
  'product_shot',
  'character',
  'room',
  'logo_3d',
  'cinematic'
]);

export function normalizeYamanakaPresetId(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  return trimmed || null;
}

export function getYamanakaPreset(presetId: unknown): YamanakaPresetConfig | null {
  const key = normalizeYamanakaPresetId(presetId);
  if (!key) return null;
  return Object.prototype.hasOwnProperty.call(YAMANAKA_PRESETS, key)
    ? YAMANAKA_PRESETS[key as YamanakaPresetId]
    : null;
}

export function listYamanakaPresets(): YamanakaPresetConfig[] {
  return YAMANAKA_PRESET_IDS.map((id) => ({ ...YAMANAKA_PRESETS[id] }));
}

export interface ResolvedYamanakaPresetInputs {
  preset: YamanakaPresetConfig | null;
  mode: YamanakaMode;
  quality_preset: string;
  target_polycount?: number;
  texture_resolution: number;
  compute: string;
  archetype: string;
  profile: string;
  enable_pbr: boolean;
  width?: number;
  height?: number;
  fps?: number;
  duration_sec?: number;
}

function _normalizeMode(raw: unknown, fallback: YamanakaMode): YamanakaMode {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const val = String(raw).trim().toLowerCase();
  if (val === '2d' || val === '3d') return val;
  throw new Error(`Invalid Yamanaka mode "${String(raw)}". Valid modes: 2d, 3d`);
}

export function resolveYamanakaPreset(
  presetId: unknown,
  overrides: Record<string, unknown> = {}
): ResolvedYamanakaPresetInputs {
  const normalizedId = normalizeYamanakaPresetId(presetId);
  const preset = normalizedId ? getYamanakaPreset(normalizedId) : null;
  if (normalizedId && !preset) {
    throw new Error(`Unknown Yamanaka preset "${normalizedId}". Valid presets: ${YAMANAKA_PRESET_IDS.join(', ')}`);
  }

  const mode = _normalizeMode(overrides.mode, preset ? preset.defaultMode : '3d');
  const rawQuality = overrides.quality_preset ?? overrides.qualityPreset;
  const rawPoly = overrides.target_polycount ?? overrides.targetPolycount;
  const rawTex = overrides.texture_resolution ?? overrides.textureResolution;
  const rawCompute = overrides.compute ?? overrides.requested_compute_mode ?? overrides.requestedComputeMode;
  const rawArch = overrides.archetype ?? overrides.domainArchetype;
  const rawProfile = overrides.profile;
  const rawPbr = overrides.enable_pbr ?? overrides.enablePbr;

  return {
    preset,
    mode,
    quality_preset: typeof rawQuality === 'string' && rawQuality.trim()
      ? rawQuality.trim()
      : (preset ? preset.quality_preset : 'normal'),
    target_polycount: rawPoly !== undefined && rawPoly !== null && rawPoly !== ''
      ? Number(rawPoly)
      : (preset ? preset.target_polycount : undefined),
    texture_resolution: rawTex !== undefined && rawTex !== null && rawTex !== ''
      ? Number(rawTex)
      : (preset ? preset.texture_resolution : 2048),
    compute: typeof rawCompute === 'string' && rawCompute.trim()
      ? rawCompute.trim()
      : (preset ? preset.compute : 'auto'),
    archetype: typeof rawArch === 'string' && rawArch.trim()
      ? rawArch.trim()
      : (preset ? preset.archetype : 'auto'),
    profile: typeof rawProfile === 'string' && rawProfile.trim()
      ? rawProfile.trim()
      : (preset ? preset.profile : 'production_pbr'),
    enable_pbr: rawPbr !== undefined && rawPbr !== null
      ? Boolean(rawPbr)
      : (preset ? preset.enable_pbr : true),
    width: preset ? preset.width : undefined,
    height: preset ? preset.height : undefined,
    fps: preset ? preset.fps : undefined,
    duration_sec: preset ? preset.durationSec : undefined
  };
}
