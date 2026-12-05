/**
 * Deterministic Prompt-to-AnimeStorySpec compiler for Yamanaka anime stories.
 * Parses structured storyboards (tables/numbered scenes) and free-form prompts into
 * validated shots, cues, camera rails, dynamic per-shot moods, and asset queries.
 */

import type {
  AnimeSceneType,
  StoryAssetQuerySpec,
  StoryAudioEngine,
  StoryAudioLanguage,
  BiomeKind,
  CameraRailKeyframe,
  CameraRailSpec,
  StoryCharacterSpec,
  StoryDialogueCue,
  StoryDubLanguage,
  StoryMotionCue,
  StoryShotSpec,
  AnimeStorySpec,
  StoryStageKind,
  ThrelteLightingPreset,
  ThrelteStageSpec,
  VfxThemeKind,
} from './story_schema';
import {
  SPRITE_EXPLICIT_RE,
  detectPromptAnimalSubject,
  isCharacterSubjectPrompt,
  resolveEffectivePreset,
  resolveArtStyle,
  extractCharacters,
  selectShotCharacterPose,
  buildContextualShotMeta,
  buildContextualDialogueLine,
  applyLlmStoryboardToSpec,
} from './prompt_characters';
import {
  type BiomeProfile,
  normalizeAutoOption,
  sanitizeEnvironmentQuery,
  resolveBiomeProfile,
  resolveSceneType,
  resolveLighting,
  resolveVfxTheme,
  resolveDynamicShotVisuals,
} from './prompt_environment';
import {
  parseStructuredStoryboard,
  hasStructuredStoryboard,
  type ParsedStoryboardScene,
} from './storyboard_parser';

export {
  detectPromptAnimalSubject,
  isCharacterSubjectPrompt,
  resolveEffectivePreset,
  resolveArtStyle,
  applyLlmStoryboardToSpec,
  parseStructuredStoryboard,
  hasStructuredStoryboard,
};

export interface PromptToSpecOptions {
  readonly fps?: number;
  readonly durationSeconds?: number;
  readonly shotCount?: number;
  readonly title?: string;
  readonly preset?: string;
  readonly stage?: StoryStageKind;
  readonly biome?: BiomeKind;
  readonly sceneType?: AnimeSceneType;
  readonly lightingPreset?: ThrelteLightingPreset;
  readonly vfxTheme?: VfxThemeKind;
  readonly soundLanguage?: string;
  readonly translateTo?: string;
  readonly audioLanguage?: StoryAudioLanguage;
  readonly dubLanguage?: StoryDubLanguage;
  readonly voiceMap?: Readonly<Record<string, string>>;
  readonly audioEngine?: StoryAudioEngine;
}

const ART_ONLY_PRESETS = new Set(['product_shot', 'room', 'logo_3d']);

/** Resolve deterministic stage discriminator ('sprite' | 'art') for a prompt and preset. */
export function resolveStageKind(
  prompt: string,
  preset?: string | null,
  explicit?: unknown
): StoryStageKind {
  const raw = typeof explicit === 'string' ? explicit.trim().toLowerCase() : '';
  if (raw === 'sprite' || raw === 'art') return raw;
  const cleanPreset = typeof preset === 'string' ? preset.trim().toLowerCase() : '';
  if (ART_ONLY_PRESETS.has(cleanPreset)) return 'art';
  if (hasStructuredStoryboard(prompt)) return 'art';
  return SPRITE_EXPLICIT_RE.test(String(prompt || '')) ? 'sprite' : 'art';
}

function slugifyRole(raw: string, defaultLabel: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  if (slug.length > 0) return slug;
  return defaultLabel;
}

function resolveDurationSeconds(prompt: string, override?: number, metadataDuration?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 4) {
    return Math.min(180, Math.round(override));
  }
  if (typeof metadataDuration === 'number' && Number.isFinite(metadataDuration) && metadataDuration >= 4) {
    return Math.min(180, Math.round(metadataDuration));
  }
  const rangeMatch = prompt.match(/\b(\d{1,3})\s*[-–—]+\s*(\d{1,3})\s*(?:detik|s|sec|secs|second|seconds)\b/i);
  if (rangeMatch) {
    const hi = Math.max(Number(rangeMatch[1]), Number(rangeMatch[2]));
    if (hi >= 4) return Math.min(180, hi);
  }
  const secMatch = prompt.match(/\b(\d{1,3})\s*(?:detik|s|sec|secs|second|seconds)\b/i);
  if (secMatch) {
    const parsed = Number(secMatch[1]);
    if (parsed >= 4 && parsed <= 180) return parsed;
  }
  return 24;
}

function slugifyShotTitle(raw: string, idx: number): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return cleaned || `scene_${idx + 1}`;
}

function resolveDefaultShotCount(totalFrames: number, durationSeconds: number, storyboardScenes?: readonly ParsedStoryboardScene[]): number {
  if (storyboardScenes && storyboardScenes.length >= 2) {
    return Math.min(totalFrames, Math.max(2, Math.min(40, storyboardScenes.length)));
  }
  if (durationSeconds < 24) return Math.min(totalFrames, 4);
  if (durationSeconds <= 36) return Math.min(totalFrames, Math.max(4, Math.floor(durationSeconds / 6)));
  const scaled = Math.min(40, Math.round(6 + ((durationSeconds - 36) * 34) / 54));
  return Math.min(totalFrames, scaled);
}

const PRESET_SHOT_LABELS: Readonly<Record<string, readonly string[]>> = {
  product_shot: ['studio_hero_angle', 'macro_detail_closeup', 'three_quarter_showcase', 'rim_light_finale', 'top_down_flatlay', 'clean_outro'],
  character: ['character_hero_stance', 'portrait_closeup', 'dynamic_motion_beat', 'dramatic_rim_pose', 'expression_beat', 'final_pose'],
  room: ['interior_wide_view', 'window_light_corner', 'furnishing_detail', 'warm_depth_pan', 'ambient_hold', 'closing_frame'],
  logo_3d: ['emblem_front_reveal', 'bevel_specular_sweep', 'angled_monolith', 'metallic_outro', 'rim_glow_hold', 'brand_lockup'],
  cinematic: ['widescreen_establishing', 'subject_tracking_shot', 'dramatic_angle_shift', 'final_horizon_hold', 'mood_transition', 'epilogue_frame']
};

function buildShots(
  totalFrames: number,
  shotCount: number,
  sceneType: AnimeSceneType,
  lightingPreset: ThrelteLightingPreset,
  vfxTheme: VfxThemeKind,
  characters: readonly StoryCharacterSpec[],
  cleanPrompt: string,
  preset?: string,
  parsedScenes?: readonly ParsedStoryboardScene[],
): StoryShotSpec[] {
  const highEnergy = sceneType === 'combat' || sceneType === 'action';
  const presetLabels = preset && (preset !== 'character' || highEnergy) ? PRESET_SHOT_LABELS[preset] : undefined;
  const labels = presetLabels
    || (highEnergy
      ? ['establishing_approach', 'dynamic_confrontation', 'kinetic_exchange', 'climax_finisher', 'aftermath_resolve', 'epilogue_horizon']
      : ['establishing_space', 'character_focus', 'shared_journey', 'closing_beat', 'gentle_outro', 'final_stillness']);
  const shots: StoryShotSpec[] = [];
  let cursor = 0;

  for (let i = 0; i < shotCount; i += 1) {
    const remainingShots = shotCount - i;
    const remainingFrames = totalFrames - cursor;
    const span = i === shotCount - 1 ? remainingFrames : Math.max(1, Math.round(remainingFrames / remainingShots));
    const end = cursor + span;
    const sbScene = parsedScenes && i < parsedScenes.length ? parsedScenes[i] : undefined;
    const shotName = sbScene ? slugifyShotTitle(sbScene.title, i) : (labels[i % labels.length] || `shot_${i + 1}`);
    const contextual = buildContextualShotMeta(i, shotName, characters, cleanPrompt, sceneType);
    const dynamicText = sbScene ? sbScene.rawText : `${shotName} ${contextual.actionBeat}`;
    const shotVisual = resolveDynamicShotVisuals(dynamicText, sceneType, lightingPreset, vfxTheme, i, shotCount);
    const pose = selectShotCharacterPose(dynamicText, shotVisual.sceneType, i);

    const visualAction = sbScene?.visualAction || contextual.actionBeat;
    const cameraAngle = sbScene?.shotDirection || contextual.cameraAngle;
    const description = sbScene
      ? `${sbScene.title} (${cameraAngle}): ${visualAction}`
      : contextual.description;

    shots.push({
      id: i + 1,
      name: shotName,
      a: cursor,
      b: end,
      light: shotVisual.light,
      sceneType: shotVisual.sceneType,
      lightingPreset: shotVisual.lightingPreset,
      vfxTheme: shotVisual.vfxTheme,
      description,
      visualAction,
      cameraAngle,
      actionBeat: visualAction,
      pose,
      ...(sbScene?.narration ? { narration: sbScene.narration } : {}),
    });
    cursor = end;
  }
  return shots;
}

function buildCameraRail(
  totalFrames: number,
  sceneType: AnimeSceneType,
  shotCount: number,
): CameraRailSpec {
  const highEnergy = sceneType === 'combat' || sceneType === 'action';
  const gentleArc = !highEnergy && sceneType !== 'study' && sceneType !== 'dialogue';
  const keyframes: CameraRailKeyframe[] = [];
  const points = Math.max(2, Math.min(24, shotCount + 1));

  for (let i = 0; i < points; i += 1) {
    const frame = i === points - 1 ? totalFrames : Math.round((i / (points - 1)) * totalFrames);
    const ratio = i / (points - 1);
    const x = Number((-2.2 + ratio * 4.4).toFixed(2));
    const y = Number((1.3 + Math.sin(ratio * Math.PI) * (highEnergy ? 0.65 : gentleArc ? 0.28 : 0.14)).toFixed(2));
    const z = Number((highEnergy ? 6.2 - Math.sin(ratio * Math.PI) * 1.4 : 5.6 - ratio * 0.7 - (gentleArc ? Math.sin(ratio * Math.PI) * 0.35 : 0)).toFixed(2));
    const dutchDeg = highEnergy ? Number((((i % 2 === 0 ? -1 : 1) * (3 + (i % 5)))).toFixed(1)) : 0;
    const fov = highEnergy ? Math.round(44 - Math.sin(ratio * Math.PI) * 6) : gentleArc ? Math.round(42 - Math.sin(ratio * Math.PI) * 3) : 40;
    keyframes.push({
      frame,
      position: [x, y, z],
      target: [0, 0.95, 0],
      dutchDeg,
      fov,
    });
  }

  return {
    keyframes,
    easing: highEnergy || sceneType === 'drama' || gentleArc ? 'quintic' : 'linear',
    trauma: highEnergy ? 0.45 : sceneType === 'drama' ? 0.12 : 0,
  };
}

function buildCuesAndMotions(
  characters: readonly StoryCharacterSpec[],
  shots: readonly StoryShotSpec[],
  fps: number,
  sceneType: AnimeSceneType,
  cleanPrompt: string,
): { cues: StoryDialogueCue[]; motionCues: StoryMotionCue[] } {
  const cues: StoryDialogueCue[] = [];
  const motionCues: StoryMotionCue[] = [];
  let prevCueEnd = 0;

  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i];
    const startSec = Number((shot.a / fps).toFixed(2));
    const endSec = Number((shot.b / fps).toFixed(2));
    const span = endSec - startSec;
    const actor = characters[i % characters.length];
    const shotSceneType = shot.sceneType || sceneType;
    const dynamicPose = shot.pose || selectShotCharacterPose(shot.visualAction || shot.description || '', shotSceneType, i);

    motionCues.push({
      id: `m${i + 1}_${actor.id}`,
      actor: actor.id,
      motion: dynamicPose,
      start: startSec,
      end: endSec,
    });

    const explicitNarration = typeof shot.narration === 'string' ? shot.narration.trim() : '';
    const minSpan = explicitNarration ? 0.4 : 1.2;
    if (span >= minSpan) {
      const leadOffset = Math.min(0.18, span * 0.06);
      const cueStart = Number(Math.max(prevCueEnd + 0.02, startSec + leadOffset).toFixed(2));
      const maxCueLen = explicitNarration ? Math.max(1.2, span - 0.1) : Math.min(3.8, span * 0.88);
      const cueEnd = Number(Math.min(endSec - 0.04, cueStart + maxCueLen).toFixed(2));
      if (cueEnd > cueStart) {
        const line = explicitNarration
          || buildContextualDialogueLine(i, actor, characters, cleanPrompt, shotSceneType);
        cues.push({
          id: `c${i + 1}_${actor.id}`,
          speaker: actor.id,
          speakerName: actor.name,
          start: cueStart,
          end: cueEnd,
          text: line,
          subtitle: line,
        });
        prevCueEnd = cueEnd;
      }
    }
  }
  return { cues, motionCues };
}

function buildAssetQueries(
  prompt: string,
  profile: BiomeProfile,
  characters: readonly StoryCharacterSpec[],
  sceneType: AnimeSceneType,
): StoryAssetQuerySpec[] {
  const cleanPrompt = sanitizeEnvironmentQuery(prompt);
  const queries: StoryAssetQuerySpec[] = [
    {
      role: 'skybox_horizon',
      kind: 'skybox',
      query: sanitizeEnvironmentQuery(profile.skyboxQuery),
      tags: ['skybox', String(profile.biome)],
    },
    {
      role: 'environment_backdrop',
      kind: 'backdrop',
      query: sanitizeEnvironmentQuery(`${profile.envQuery} ${cleanPrompt.split(' ').slice(0, 5).join(' ')}`),
      tags: ['backdrop', String(profile.biome)],
    },
    {
      role: 'scene_bgm',
      kind: 'audio',
      query: sanitizeEnvironmentQuery(sceneType === 'combat' || sceneType === 'action'
        ? `${profile.biome.replace(/_/g, ' ')} orchestral percussion action score`
        : `${profile.biome.replace(/_/g, ' ')} calm acoustic background music`),
      tags: ['bgm', String(sceneType)],
    },
    {
      role: 'scene_ambience',
      kind: 'audio',
      query: sanitizeEnvironmentQuery(profile.ambienceQuery),
      tags: ['ambience', 'sfx'],
    },
  ];

  for (const ch of characters) {
    const cleanName = sanitizeEnvironmentQuery(ch.name);
    queries.push({
      role: `character_${slugifyRole(ch.id, 'actor')}`,
      kind: 'character',
      query: sanitizeEnvironmentQuery(`${cleanName} ${ch.species.replace(/_/g, ' ')} full body reference`),
      tags: ['character', String(ch.species)],
    });
    queries.push({
      role: `voice_${slugifyRole(ch.id, 'actor')}`,
      kind: 'voice',
      query: sanitizeEnvironmentQuery(`${cleanName} voice dialogue cue`),
      tags: ['voice', ch.id],
    });
  }
  return queries;
}

/** Compile a free-form prompt or structured storyboard into a validated AnimeStorySpec. */
export function compilePromptToStorySpec(
  prompt: string,
  options: PromptToSpecOptions = {},
): AnimeStorySpec {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('compilePromptToStorySpec requires a non-empty prompt');
  }

  const parsedStoryboard = parseStructuredStoryboard(cleanPrompt);
  const fps = Number.isInteger(options.fps) && (options.fps || 0) > 0 ? Number(options.fps) : 24;
  const durationSeconds = resolveDurationSeconds(cleanPrompt, options.durationSeconds, parsedStoryboard?.metadata.durationSeconds);
  const totalFrames = durationSeconds * fps;
  const explicitPreset = normalizeAutoOption(options.preset)?.toLowerCase() || '';
  const presetId = resolveEffectivePreset(cleanPrompt, explicitPreset || undefined);
  const normalizedBiome = normalizeAutoOption(options.biome) as BiomeKind | undefined;
  const effectiveBiome = normalizedBiome || (presetId === 'room' ? 'study_room' : undefined);
  const profile = resolveBiomeProfile(cleanPrompt, effectiveBiome);
  const sceneType = resolveSceneType(cleanPrompt, normalizeAutoOption(options.sceneType) as AnimeSceneType | undefined);
  const explicitLight = normalizeAutoOption(options.lightingPreset) as ThrelteLightingPreset | undefined;
  const hasOutdoorWords = /\b(cyber|neon|midnight|night|sunset|dusk|afternoon|river|ocean|forest|outdoor)\b/i.test(cleanPrompt);
  const effectiveLightOverride = explicitLight
    || ((presetId === 'product_shot' || presetId === 'logo_3d' || presetId === 'room') && !hasOutdoorWords
      ? 'studio'
      : undefined);
  const lightingPreset = resolveLighting(cleanPrompt, profile, effectiveLightOverride);
  const explicitVfx = normalizeAutoOption(options.vfxTheme) as VfxThemeKind | undefined;
  const effectiveVfxOverride = explicitVfx
    || ((presetId === 'product_shot' || presetId === 'logo_3d') ? 'none' : undefined);
  const vfxTheme = resolveVfxTheme(cleanPrompt, profile, sceneType, effectiveVfxOverride);
  const characters = extractCharacters(cleanPrompt, sceneType);
  const defaultShots = resolveDefaultShotCount(totalFrames, durationSeconds, parsedStoryboard?.scenes);
  const shotCount = Number.isInteger(options.shotCount) && (options.shotCount || 0) >= 1
    ? Math.min(totalFrames, Number(options.shotCount))
    : defaultShots;

  const stage = resolveStageKind(cleanPrompt, explicitPreset || presetId, options.stage);
  const artStyle = resolveArtStyle(cleanPrompt, presetId, sceneType);
  const shots = buildShots(
    totalFrames,
    shotCount,
    sceneType,
    lightingPreset,
    vfxTheme,
    characters,
    cleanPrompt,
    explicitPreset || presetId || undefined,
    parsedStoryboard?.scenes
  );
  const cameraRail = buildCameraRail(totalFrames, sceneType, shotCount);
  const { cues, motionCues } = buildCuesAndMotions(characters, shots, fps, sceneType, cleanPrompt);
  const beatFrameSet = new Set<number>();
  for (const shot of shots) beatFrameSet.add(shot.a);
  if (sceneType === 'combat' || sceneType === 'action') {
    for (const shot of shots) {
      const mid = Math.floor((shot.a + shot.b) / 2);
      if (mid > shot.a && mid < totalFrames) beatFrameSet.add(mid);
    }
  }
  const beatFrames = [...beatFrameSet].sort((a, b) => a - b);
  const assetQueries = buildAssetQueries(cleanPrompt, profile, characters, sceneType);

  const title = options.title?.trim()
    || parsedStoryboard?.metadata.title
    || cleanPrompt.replace(/[.!?]+$/, '').slice(0, 72);
  const shotDescription = shots[0]?.description || `${title} — ${sceneType}`;

  const threlteStage: ThrelteStageSpec = {
    engine: stage,
    preset: lightingPreset,
    vfxTheme,
    environment: String(profile.biome),
    artStyle,
    anamorphic: sceneType === 'combat' || sceneType === 'action' || sceneType === 'drama',
    bloomStrength: sceneType === 'combat' || sceneType === 'action' ? 0.65 : 0.4,
    dofFocus: 5.2,
    dofAperture: 0.0004,
    renderMode: 'manual',
  };

  const resolvedAudioLang = (options.audioLanguage ?? (
    options.soundLanguage === 'ja' || options.soundLanguage === 'en' || options.soundLanguage === 'id'
      ? options.soundLanguage
      : undefined
  )) as StoryAudioLanguage | undefined;
  const resolvedDubLang = (options.dubLanguage ?? (
    options.translateTo === 'none' || options.translateTo === 'id' || options.translateTo === 'en' || options.translateTo === 'ja'
      ? options.translateTo
      : undefined
  )) as StoryDubLanguage | undefined;

  return {
    title,
    version: '4.0',
    biome: profile.biome,
    sceneType,
    stage,
    artStyle,
    shotDescription,
    fps,
    totalFrames,
    aiImageGeneration: false,
    waterWakePhysics: profile.waterWakePhysics,
    characters,
    shots,
    cues,
    motionCues,
    beatFrames,
    lightingPreset,
    cameraRail,
    threlteStage,
    prompt: cleanPrompt,
    assetQueries,
    ...(resolvedAudioLang ? { audioLanguage: resolvedAudioLang } : {}),
    ...(resolvedDubLang ? { dubLanguage: resolvedDubLang } : {}),
    ...(options.voiceMap ? { voiceMap: options.voiceMap } : {}),
    ...(options.audioEngine ? { audioEngine: options.audioEngine } : {}),
  };
}
