/**
 * Declarative AnimeStorySpec schema and deterministic validator for Yamanaka.
 * Supports multi-species procedural rigs, biomes, multi-speaker cues, prompt metadata, and backdrop plates.
 */

import type { ThrelteLightingPreset, VfxThemeKind } from '@konoha/contracts';
export type { ThrelteLightingPreset, VfxThemeKind };

export type BiomeKind =
  | 'river_meadow'
  | 'sky_tower'
  | 'village_bridge'
  | 'study_room'
  | 'indoor_hall'
  | 'dialogue_stage'
  | 'slice_of_life'
  | 'drama_stage'
  | 'ambient_garden'
  | (string & {});
export type SpeciesKind =
  | 'duckling'
  | 'mother_duck'
  | 'human_apprentice'
  | 'shinobi'
  | 'civilian'
  | 'scholar'
  | 'firefly'
  | 'prop'
  | (string & {});
export type AnimeSceneType =
  | 'dialogue'
  | 'slice_of_life'
  | 'drama'
  | 'study'
  | 'indoor'
  | 'ambient'
  | 'action'
  | 'combat'
  | (string & {});
export type CameraRailEasing = 'linear' | 'quintic';
export type ThrelteRenderMode = 'manual' | 'always';
export type StoryStageKind = 'sprite' | 'art';
export type StoryAssetQueryKind = 'audio' | 'voice' | 'skybox' | 'backdrop' | 'prop' | 'character';
export type StoryAudioLanguage = 'ja' | 'en' | 'id';
export type StoryDubLanguage = 'none' | 'id' | 'en' | 'ja';
export type StoryAudioEngine = 'edge-tts' | 'piper';

export interface StoryBackdropPlateSpec {
  readonly id: string;
  readonly url: string;
  readonly position?: readonly [number, number, number];
  readonly scale?: readonly [number, number];
  readonly parallaxFactor?: number;
}

export interface StoryAssetQuerySpec {
  readonly role: string;
  readonly kind: StoryAssetQueryKind;
  readonly query: string;
  readonly tags?: readonly string[];
}

export interface CameraRailKeyframe {
  readonly frame: number;
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly dutchDeg?: number;
  readonly fov?: number;
}

export interface CameraRailSpec {
  readonly keyframes: readonly CameraRailKeyframe[];
  readonly easing?: CameraRailEasing;
  readonly trauma?: number;
}

export interface ThrelteStageSpec {
  readonly engine?: StoryStageKind;
  readonly preset?: ThrelteLightingPreset;
  readonly vfxTheme?: VfxThemeKind;
  readonly environment?: string;
  readonly artStyle?: string;
  readonly anamorphic?: boolean;
  readonly bloomStrength?: number;
  readonly dofFocus?: number;
  readonly dofAperture?: number;
  readonly renderMode?: ThrelteRenderMode;
}

export interface StoryMotionCue {
  readonly id: string;
  readonly actor: string;
  readonly motion: string;
  readonly start: number;
  readonly end: number;
}

export interface StoryCharacterSpec {
  readonly id: string;
  readonly name: string;
  readonly species: SpeciesKind;
  readonly sourceType: 'procedural_svg';
  readonly pitchShift?: number;
  readonly role?: string;
  readonly hairColor?: string;
  readonly outfitColor?: string;
  readonly accentColor?: string;
  readonly heightScale?: number;
  readonly pose?: string;
}

export interface StoryShotSpec {
  readonly id: number;
  readonly name: string;
  readonly a: number;
  readonly b: number;
  readonly light: string;
  readonly sceneType?: AnimeSceneType;
  readonly lightingPreset?: ThrelteLightingPreset;
  readonly vfxTheme?: VfxThemeKind;
  readonly description?: string;
  readonly visualAction?: string;
  readonly cameraAngle?: string;
  readonly actionBeat?: string;
  readonly narration?: string;
  readonly mood?: string;
  readonly pose?: string;
  readonly skyboxUrl?: string;
  readonly backdropPlates?: readonly StoryBackdropPlateSpec[];
}

export interface StoryDialogueCue {
  readonly id: string;
  readonly speaker: string;
  readonly speakerName?: string;
  readonly start: number;
  readonly end: number;
  readonly text?: string;
  readonly subtitle?: string;
  readonly voiceUrl?: string;
  readonly voiceFile?: string;
}

export interface AnimeStorySpec {
  readonly title: string;
  readonly version: '4.0';
  readonly biome: BiomeKind;
  readonly sceneType?: AnimeSceneType;
  readonly stage?: StoryStageKind;
  readonly artStyle?: string;
  readonly shotDescription?: string;
  readonly fps: number;
  readonly totalFrames: number;
  readonly width?: number;
  readonly height?: number;
  readonly aiImageGeneration: false;
  readonly waterWakePhysics: boolean;
  readonly characters: readonly StoryCharacterSpec[];
  readonly shots: readonly StoryShotSpec[];
  readonly cues: readonly StoryDialogueCue[];
  readonly motionCues?: readonly StoryMotionCue[];
  readonly beatFrames?: readonly number[];
  readonly lightingPreset?: ThrelteLightingPreset;
  readonly cameraRail?: CameraRailSpec;
  readonly threlteStage?: ThrelteStageSpec;
  readonly prompt?: string;
  readonly skyboxUrl?: string;
  readonly backdropPlates?: readonly StoryBackdropPlateSpec[];
  readonly assetQueries?: readonly StoryAssetQuerySpec[];
  readonly audioMixPath?: string;
  readonly audioLanguage?: StoryAudioLanguage;
  readonly dubLanguage?: StoryDubLanguage;
  readonly voiceMap?: Readonly<Record<string, string>>;
  readonly audioEngine?: StoryAudioEngine;
}

export interface ThrelteCinemaFields {
  readonly lightingPreset?: ThrelteLightingPreset;
  readonly cameraRail?: CameraRailSpec;
  readonly threlteStage?: ThrelteStageSpec;
}

export const BIOME_KINDS: readonly string[] = Object.freeze([
  'river_meadow',
  'sky_tower',
  'village_bridge',
  'study_room',
  'indoor_hall',
  'dialogue_stage',
  'slice_of_life',
  'drama_stage',
  'ambient_garden',
  'desert_dunes',
  'forest_glade'
]);
export const SCENE_TYPES: readonly string[] = Object.freeze([
  'dialogue',
  'slice_of_life',
  'drama',
  'study',
  'indoor',
  'ambient',
  'action',
  'combat'
]);
export const LIGHTING_PRESETS: readonly ThrelteLightingPreset[] = Object.freeze(['studio', 'anime-cel', 'sunset', 'cyberpunk']);
export const VFX_THEMES: readonly VfxThemeKind[] = Object.freeze(['none', 'ambient', 'dust_motes', 'petals', 'rain', 'embers', 'runic']);
export const STORY_STAGES: readonly StoryStageKind[] = Object.freeze(['sprite', 'art']);
export const AUDIO_LANGUAGES: readonly StoryAudioLanguage[] = Object.freeze(['ja', 'en', 'id']);
export const DUB_LANGUAGES: readonly StoryDubLanguage[] = Object.freeze(['none', 'id', 'en', 'ja']);
export const AUDIO_ENGINES: readonly StoryAudioEngine[] = Object.freeze(['edge-tts', 'piper']);

const VALID_LIGHTING_PRESETS = new Set<string>(LIGHTING_PRESETS);
const VALID_RAIL_EASINGS = new Set<string>(['linear', 'quintic']);
const VALID_RENDER_MODES = new Set<string>(['manual', 'always']);
const VALID_STAGE_ENGINES = new Set<string>(STORY_STAGES);
const VALID_VFX_THEMES = new Set<string>(VFX_THEMES);
const VALID_ASSET_QUERY_KINDS = new Set<string>(['audio', 'voice', 'skybox', 'backdrop', 'prop', 'character']);
const VALID_AUDIO_LANGUAGES = new Set<string>(AUDIO_LANGUAGES);
const VALID_DUB_LANGUAGES = new Set<string>(DUB_LANGUAGES);
const VALID_AUDIO_ENGINES = new Set<string>(AUDIO_ENGINES);

function isFiniteVec2(v: unknown): v is readonly [number, number] {
  return Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function isFiniteVec3(v: unknown): v is readonly [number, number, number] {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function validateBackdropPlates(
  plates: readonly StoryBackdropPlateSpec[] | undefined,
  scope: string,
  problems: string[],
): void {
  if (!plates) return;
  for (let i = 0; i < plates.length; i += 1) {
    const plate = plates[i];
    if (!plate || typeof plate.id !== 'string' || !plate.id.trim()) {
      problems.push(`${scope}.backdropPlates[${i}].id must be a non-empty string`);
    }
    if (!plate || typeof plate.url !== 'string' || !plate.url.trim()) {
      problems.push(`${scope}.backdropPlates[${i}].url must be a non-empty string`);
    }
    if (plate?.position !== undefined && !isFiniteVec3(plate.position)) {
      problems.push(`${scope}.backdropPlates[${i}].position must be [x,y,z]`);
    }
    if (plate?.scale !== undefined && !isFiniteVec2(plate.scale)) {
      problems.push(`${scope}.backdropPlates[${i}].scale must be [w,h]`);
    }
    if (plate?.parallaxFactor !== undefined && !(typeof plate.parallaxFactor === 'number' && Number.isFinite(plate.parallaxFactor))) {
      problems.push(`${scope}.backdropPlates[${i}].parallaxFactor must be finite`);
    }
  }
}

export function validateThrelteCinemaFields(
  spec: ThrelteCinemaFields,
  totalFrames: number,
  problems: string[],
): void {
  if (spec.lightingPreset !== undefined && !VALID_LIGHTING_PRESETS.has(String(spec.lightingPreset))) {
    problems.push(`Invalid lightingPreset '${String(spec.lightingPreset)}'`);
  }
  if (spec.cameraRail !== undefined) {
    const rail = spec.cameraRail;
    if (!rail || !Array.isArray(rail.keyframes) || rail.keyframes.length < 2) {
      problems.push('cameraRail.keyframes must contain at least 2 keyframes');
    } else {
      let prevFrame = -1;
      for (let i = 0; i < rail.keyframes.length; i += 1) {
        const kf = rail.keyframes[i];
        if (!Number.isInteger(kf.frame) || kf.frame < 0 || kf.frame > totalFrames) {
          problems.push(`cameraRail.keyframes[${i}].frame (${kf.frame}) must be an integer in [0, ${totalFrames}]`);
        }
        if (kf.frame <= prevFrame) {
          problems.push(`cameraRail.keyframes[${i}].frame (${kf.frame}) must strictly increase`);
        }
        prevFrame = kf.frame;
        if (!isFiniteVec3(kf.position)) problems.push(`cameraRail.keyframes[${i}].position must be [x,y,z]`);
        if (!isFiniteVec3(kf.target)) problems.push(`cameraRail.keyframes[${i}].target must be [x,y,z]`);
        if (kf.fov !== undefined && (!(kf.fov > 5 && kf.fov < 160))) {
          problems.push(`cameraRail.keyframes[${i}].fov must be in (5, 160)`);
        }
      }
    }
    if (rail?.easing !== undefined && !VALID_RAIL_EASINGS.has(String(rail.easing))) {
      problems.push(`Invalid cameraRail.easing '${String(rail.easing)}'`);
    }
    if (rail?.trauma !== undefined && (!(typeof rail.trauma === 'number' && rail.trauma >= 0 && rail.trauma <= 1))) {
      problems.push('cameraRail.trauma must be in [0, 1]');
    }
  }
  if (spec.threlteStage !== undefined) {
    const stage = spec.threlteStage;
    if (!stage || typeof stage !== 'object') {
      problems.push('threlteStage must be an object');
    } else {
      if (stage.preset !== undefined && !VALID_LIGHTING_PRESETS.has(String(stage.preset))) {
        problems.push(`Invalid threlteStage.preset '${String(stage.preset)}'`);
      }
      if (stage.vfxTheme !== undefined && !VALID_VFX_THEMES.has(String(stage.vfxTheme))) {
        problems.push(`Invalid threlteStage.vfxTheme '${String(stage.vfxTheme)}'`);
      }
      if (stage.renderMode !== undefined && !VALID_RENDER_MODES.has(String(stage.renderMode))) {
        problems.push(`Invalid threlteStage.renderMode '${String(stage.renderMode)}'`);
      }
      if (stage.engine !== undefined && !VALID_STAGE_ENGINES.has(String(stage.engine))) {
        problems.push(`Invalid threlteStage.engine '${String(stage.engine)}'`);
      }
      if (stage.bloomStrength !== undefined && (!(typeof stage.bloomStrength === 'number' && stage.bloomStrength >= 0))) {
        problems.push('threlteStage.bloomStrength must be >= 0');
      }
      if (stage.dofAperture !== undefined && (!(typeof stage.dofAperture === 'number' && stage.dofAperture >= 0))) {
        problems.push('threlteStage.dofAperture must be >= 0');
      }
    }
  }
}

export interface AnimeStoryValidation {
  readonly ok: boolean;
  readonly problems: string[];
  readonly durationSeconds: number;
  readonly speakers: string[];
}

function validateAudioFields(spec: AnimeStorySpec, problems: string[]): void {
  if (spec.audioLanguage !== undefined && !VALID_AUDIO_LANGUAGES.has(String(spec.audioLanguage))) {
    problems.push(`Invalid audioLanguage '${String(spec.audioLanguage)}'`);
  }
  if (spec.dubLanguage !== undefined && !VALID_DUB_LANGUAGES.has(String(spec.dubLanguage))) {
    problems.push(`Invalid dubLanguage '${String(spec.dubLanguage)}'`);
  }
  if (spec.audioEngine !== undefined && !VALID_AUDIO_ENGINES.has(String(spec.audioEngine))) {
    problems.push(`Invalid audioEngine '${String(spec.audioEngine)}'`);
  }
  if (spec.voiceMap === undefined) return;
  if (!spec.voiceMap || typeof spec.voiceMap !== 'object' || Array.isArray(spec.voiceMap)) {
    problems.push('voiceMap must be an object mapping speaker ids to voice ids');
    return;
  }
  for (const [spk, voiceId] of Object.entries(spec.voiceMap)) {
    if (!spk.trim() || typeof voiceId !== 'string' || !voiceId.trim() || /[\r\n\0]/.test(voiceId)) {
      problems.push(`voiceMap['${spk}'] must be a safe non-empty voice id`);
    }
  }
}

export function validateAnimeStorySpec(spec: AnimeStorySpec): AnimeStoryValidation {
  const problems: string[] = [];
  if (!spec || spec.version !== '4.0') {
    problems.push('AnimeStorySpec requires version "4.0"');
  }
  if (spec?.stage !== undefined && !VALID_STAGE_ENGINES.has(String(spec.stage))) {
    problems.push(`Invalid stage '${String(spec.stage)}'`);
  }
  if (spec.aiImageGeneration !== false) {
    problems.push('AnimeStorySpec forbids external AI image generation (aiImageGeneration must be false)');
  }
  if (!Number.isInteger(spec.fps) || spec.fps <= 0 || !Number.isInteger(spec.totalFrames) || spec.totalFrames <= 0) {
    problems.push('fps and totalFrames must be positive integers');
  }

  let cursor = 0;
  for (const shot of spec.shots || []) {
    if (!Number.isInteger(shot.a) || !Number.isInteger(shot.b) || shot.a >= shot.b) {
      problems.push(`Invalid shot interval [${shot.a}, ${shot.b}) on shot ${shot.id}`);
    }
    if (shot.a !== cursor) {
      problems.push(`Timeline gap or overlap at frame ${cursor} before shot ${shot.id}`);
    }
    if (shot.vfxTheme !== undefined && !VALID_VFX_THEMES.has(String(shot.vfxTheme))) {
      problems.push(`Invalid shot ${shot.id} vfxTheme '${String(shot.vfxTheme)}'`);
    }
    if (shot.lightingPreset !== undefined && !VALID_LIGHTING_PRESETS.has(String(shot.lightingPreset))) {
      problems.push(`Invalid shot ${shot.id} lightingPreset '${String(shot.lightingPreset)}'`);
    }
    validateBackdropPlates(shot.backdropPlates, `shots[${shot.id}]`, problems);
    cursor = shot.b;
  }
  if (cursor !== spec.totalFrames) {
    problems.push(`Shots cover ${cursor} frames instead of ${spec.totalFrames}`);
  }

  const charIds = new Set((spec.characters || []).map((c) => c.id));
  for (const c of spec.characters || []) {
    if (c.sourceType !== 'procedural_svg') {
      problems.push(`Character ${c.id} must use procedural_svg sourceType`);
    }
    if (c.heightScale !== undefined && (typeof c.heightScale !== 'number' || !Number.isFinite(c.heightScale) || c.heightScale <= 0)) {
      problems.push(`Character ${c.id} heightScale must be a positive finite number`);
    }
  }

  const durationSeconds = spec.fps > 0 ? spec.totalFrames / spec.fps : 0;
  const speakers = new Set<string>();
  let prevEnd = 0;
  for (const cue of spec.cues || []) {
    speakers.add(cue.speaker);
    if (!charIds.has(cue.speaker)) {
      problems.push(`Cue ${cue.id} references unknown speaker '${cue.speaker}'`);
    }
    if (cue.end <= cue.start || cue.start < 0 || cue.end > durationSeconds) {
      problems.push(`Cue ${cue.id} interval [${cue.start}, ${cue.end}] out of [0, ${durationSeconds}]`);
    }
    if (cue.start < prevEnd - 1e-3) {
      problems.push(`Cue ${cue.id} overlaps previous cue end ${prevEnd}`);
    }
    prevEnd = cue.end;
  }

  for (const mc of spec.motionCues || []) {
    if (!charIds.has(mc.actor)) {
      problems.push(`MotionCue ${mc.id} references unknown actor '${mc.actor}'`);
    }
    if (!mc.motion || !String(mc.motion).trim()) {
      problems.push(`MotionCue ${mc.id} requires a non-empty motion`);
    }
    if (mc.end <= mc.start || mc.start < 0 || mc.end > durationSeconds) {
      problems.push(`MotionCue ${mc.id} interval [${mc.start}, ${mc.end}] out of [0, ${durationSeconds}]`);
    }
  }

  validateBackdropPlates(spec.backdropPlates, 'storySpec', problems);

  for (let i = 0; i < (spec.assetQueries || []).length; i += 1) {
    const q = spec.assetQueries![i];
    if (!q || typeof q.role !== 'string' || !q.role.trim()) {
      problems.push(`assetQueries[${i}].role must be a non-empty string`);
    }
    if (!q || !VALID_ASSET_QUERY_KINDS.has(String(q.kind))) {
      problems.push(`assetQueries[${i}].kind '${String(q?.kind)}' is invalid`);
    }
    if (!q || typeof q.query !== 'string' || !q.query.trim()) {
      problems.push(`assetQueries[${i}].query must be a non-empty string`);
    }
  }

  validateThrelteCinemaFields(spec, spec.totalFrames, problems);
  validateAudioFields(spec, problems);

  return {
    ok: problems.length === 0,
    problems,
    durationSeconds,
    speakers: [...speakers],
  };
}
