/**
 * Deterministic Prompt-to-StorySpecV4 compiler for Yamanaka v4.
 * Converts free-form story prompts into validated shots, cues, camera rails, and dynamic asset queries.
 */

import type {
  AnimeSceneType,
  AssetQuerySpecV4,
  BiomeKind,
  CameraRailKeyframe,
  CameraRailSpec,
  CharacterSpecV4,
  DialogueCueV4,
  MotionCueV4,
  ShotSpecV4,
  SpeciesKind,
  StorySpecV4,
  StoryStageKind,
  ThrelteLightingPreset,
  ThrelteStageSpec,
  VfxThemeKind,
} from './story_schema';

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
}

const SPRITE_EXPLICIT_RE = /\b(ninja|shinobi|konoha|naruto|sasuke|kakashi|hokage|kage|jonin|anbu|akatsuki|chunin|genin|sannin|sharingan|kunai|shuriken)\b/i;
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
  return SPRITE_EXPLICIT_RE.test(String(prompt || '')) ? 'sprite' : 'art';
}

interface BiomeProfile {
  readonly biome: BiomeKind;
  readonly envQuery: string;
  readonly skyboxQuery: string;
  readonly ambienceQuery: string;
  readonly waterWakePhysics: boolean;
  readonly defaultVfx: VfxThemeKind;
  readonly defaultLight: ThrelteLightingPreset;
}

const BIOME_RULES: readonly { readonly re: RegExp; readonly profile: BiomeProfile }[] = [
  {
    re: /\b(desert|dune|sand|oasis|canyon|mesa|arid)\b/i,
    profile: {
      biome: 'desert_dunes',
      envQuery: 'desert sand dunes sandstone canyon horizon',
      skyboxQuery: 'golden desert sunset sky atmosphere panorama',
      ambienceQuery: 'desert wind sandstorm ambient sound',
      waterWakePhysics: false,
      defaultVfx: 'dust_motes',
      defaultLight: 'sunset',
    },
  },
  {
    re: /\b(river|stream|brook|pond|lake|waterfall|meadow|duck|duckling)\b/i,
    profile: {
      biome: 'river_meadow',
      envQuery: 'sunlit forest river bank meadow foliage',
      skyboxQuery: 'bright morning meadow sky clouds panorama',
      ambienceQuery: 'flowing river stream birds ambient sound',
      waterWakePhysics: true,
      defaultVfx: 'petals',
      defaultLight: 'anime-cel',
    },
  },
  {
    re: /\b(forest|woods|jungle|cedar|bamboo|canopy|glade|tree)\b/i,
    profile: {
      biome: 'forest_glade',
      envQuery: 'ancient cedar forest glade dappled sunlight trees',
      skyboxQuery: 'sunlit forest canopy sky rays panorama',
      ambienceQuery: 'forest wind rustling leaves ambient sound',
      waterWakePhysics: false,
      defaultVfx: 'petals',
      defaultLight: 'anime-cel',
    },
  },
  {
    re: /\b(rain|neon|alley|cyber|city|rooftop|skyscraper|midnight|storm)\b/i,
    profile: {
      biome: 'sky_tower',
      envQuery: 'rainy city rooftop skyline night lanterns',
      skyboxQuery: 'stormy midnight clouds neon sky panorama',
      ambienceQuery: 'heavy rain distant thunder ambient sound',
      waterWakePhysics: false,
      defaultVfx: 'rain',
      defaultLight: 'cyberpunk',
    },
  },
  {
    re: /\b(study|library|classroom|tea|desk|cafe|room|indoor|dojo|hall|office)\b/i,
    profile: {
      biome: 'study_room',
      envQuery: 'warm wooden study room window light bookshelves',
      skyboxQuery: 'soft afternoon window sunlight interior atmosphere',
      ambienceQuery: 'quiet room clock warm indoor ambience',
      waterWakePhysics: false,
      defaultVfx: 'dust_motes',
      defaultLight: 'studio',
    },
  },
  {
    re: /\b(village|bridge|shrine|courtyard|sakura|cherry|garden|town)\b/i,
    profile: {
      biome: 'village_bridge',
      envQuery: 'traditional wooden bridge courtyard cherry trees',
      skyboxQuery: 'clear spring sunset clouds sky panorama',
      ambienceQuery: 'gentle courtyard breeze wind chimes ambience',
      waterWakePhysics: false,
      defaultVfx: 'petals',
      defaultLight: 'sunset',
    },
  },
];

const DEFAULT_BIOME_PROFILE: BiomeProfile = {
  biome: 'ambient_garden',
  envQuery: 'scenic hillside horizon trees open sky',
  skyboxQuery: 'golden hour clouds sky panorama',
  ambienceQuery: 'open air wind nature ambient sound',
  waterWakePhysics: false,
  defaultVfx: 'ambient',
  defaultLight: 'anime-cel',
};

function sanitizeQueryText(raw: string): string {
  // Strip explicit dimension-lock words so asset queries stay free-form across media types.
  return raw
    .replace(/\b2d\b/gi, '')
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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

function resolveBiomeProfile(prompt: string, override?: BiomeKind): BiomeProfile {
  if (override) {
    const matched = BIOME_RULES.find((r) => r.profile.biome === override);
    if (matched) return matched.profile;
    const clean = sanitizeQueryText(String(override).replace(/_/g, ' '));
    return {
      biome: override,
      envQuery: `${clean} landscape environment`,
      skyboxQuery: `${clean} sky atmosphere panorama`,
      ambienceQuery: `${clean} ambient soundscape`,
      waterWakePhysics: /(river|water|ocean|lake|pond|sea)/i.test(clean),
      defaultVfx: 'ambient',
      defaultLight: 'anime-cel',
    };
  }
  for (const rule of BIOME_RULES) {
    if (rule.re.test(prompt)) return rule.profile;
  }
  return DEFAULT_BIOME_PROFILE;
}

function resolveSceneType(prompt: string, override?: AnimeSceneType): AnimeSceneType {
  if (override) return override;
  if (/\b(fight|battle|duel|clash|vs\.?|versus|ambush|strike|combat|sword|scythe|kunai)\b/i.test(prompt)) {
    return 'combat';
  }
  if (/\b(chase|dash|sprint|race|escape|leap|action|run)\b/i.test(prompt)) return 'action';
  if (/\b(study|tea|classroom|library|reading|coffee|quiet)\b/i.test(prompt)) return 'study';
  if (/\b(drama|farewell|memory|storm|shadow|grief)\b/i.test(prompt)) return 'drama';
  if (/\b(talk|conversation|dialogue|meeting|chat)\b/i.test(prompt)) return 'dialogue';
  if (/\b(daily|afternoon|morning|walk|journey|meadow)\b/i.test(prompt)) return 'slice_of_life';
  return 'ambient';
}

function resolveLighting(prompt: string, profile: BiomeProfile, override?: ThrelteLightingPreset): ThrelteLightingPreset {
  if (override) return override;
  if (/\b(cyber|neon|midnight|night|moon|noir)\b/i.test(prompt)) return 'cyberpunk';
  if (/\b(sunset|dusk|golden|amber|crimson|dawn|warm)\b/i.test(prompt)) return 'sunset';
  if (/\b(study|indoor|studio|hall|office)\b/i.test(prompt)) return 'studio';
  return profile.defaultLight;
}

function resolveVfxTheme(prompt: string, profile: BiomeProfile, sceneType: AnimeSceneType, override?: VfxThemeKind): VfxThemeKind {
  if (override) return override;
  if (/\b(rain|storm|monsoon|drizzle)\b/i.test(prompt)) return 'rain';
  if (/\b(fire|flame|ember|volcano|spark|explosion)\b/i.test(prompt)) return 'embers';
  if (/\b(chakra|jutsu|magic|spell|rune|seal|vortex|aura)\b/i.test(prompt)) return 'runic';
  if (/\b(sakura|petal|blossom|flower)\b/i.test(prompt)) return 'petals';
  if (/\b(dust|sand|desert|sunbeam|study)\b/i.test(prompt)) return 'dust_motes';
  if (sceneType === 'combat') return 'embers';
  return profile.defaultVfx;
}

function inferSpecies(name: string, sceneType: AnimeSceneType): SpeciesKind {
  if (/duckling/i.test(name)) return 'duckling';
  if (/duck/i.test(name)) return 'mother_duck';
  if (/\b(shinobi|ninja|jonin|akatsuki|anbu|kage|chunin|genin|sannin|zetsu|samurai)\b/i.test(name)) return 'shinobi';
  if (/\b(scholar|sensei|teacher|student|librarian)\b/i.test(name)) return 'scholar';
  if (sceneType === 'combat' || sceneType === 'action') return 'shinobi';
  if (sceneType === 'study') return 'scholar';
  return 'civilian';
}

function extractCharacters(prompt: string, sceneType: AnimeSceneType): CharacterSpecV4[] {
  const vsMatch = prompt.match(/([A-Za-z][A-Za-z0-9' -]{1,28}?)\s+(?:vs\.?|versus|against)\s+([A-Za-z][A-Za-z0-9' -]{1,28}?)(?:\s+(?:in|at|on|under|during|with|for)\b|[.,!?;]|$)/i);
  if (vsMatch) {
    const cleanA = sanitizeQueryText(vsMatch[1]).replace(/^(?:an?|the)\s+/i, '').trim() || 'Lead Fighter';
    const cleanB = sanitizeQueryText(vsMatch[2]).replace(/^(?:an?|the)\s+/i, '').trim() || 'Rival';
    const idA = `01_${slugifyRole(cleanA, 'lead')}`;
    let idB = `02_${slugifyRole(cleanB, 'rival')}`;
    if (idB === idA) idB = '02_rival';
    return [
      { id: idA, name: cleanA, species: inferSpecies(cleanA, sceneType), sourceType: 'procedural_svg', pitchShift: 0.96 },
      { id: idB, name: cleanB, species: inferSpecies(cleanB, sceneType), sourceType: 'procedural_svg', pitchShift: 1.08 },
    ];
  }

  if (sceneType === 'study' || sceneType === 'dialogue' || sceneType === 'slice_of_life') {
    return [
      { id: '01_lead', name: 'Aoi', species: 'scholar', sourceType: 'procedural_svg', pitchShift: 1.04 },
      { id: '02_companion', name: 'Ren', species: 'civilian', sourceType: 'procedural_svg', pitchShift: 0.94 },
    ];
  }
  return [
    { id: '01_protagonist', name: 'Shinobi Lead', species: inferSpecies(prompt, sceneType), sourceType: 'procedural_svg', pitchShift: 0.96 },
    { id: '02_counterpart', name: 'Challenger', species: inferSpecies(prompt, sceneType), sourceType: 'procedural_svg', pitchShift: 1.1 },
  ];
}

function resolveDurationSeconds(prompt: string, override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 4) {
    return Math.min(180, Math.round(override));
  }
  const secMatch = prompt.match(/\b(\d{1,3})\s*(?:s|sec|secs|second|seconds)\b/i);
  if (secMatch) {
    const parsed = Number(secMatch[1]);
    if (parsed >= 4 && parsed <= 180) return parsed;
  }
  return 24;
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
  preset?: string,
): ShotSpecV4[] {
  const highEnergy = sceneType === 'combat' || sceneType === 'action';
  const presetLabels = preset ? PRESET_SHOT_LABELS[preset] : undefined;
  const labels = presetLabels
    || (highEnergy
      ? ['establishing_approach', 'ambush_confrontation', 'clash_exchange', 'climax_finisher', 'aftermath_resolve', 'epilogue_horizon']
      : ['establishing_space', 'character_focus', 'quiet_exchange', 'closing_beat', 'gentle_outro', 'final_stillness']);
  const baseLight = lightingPreset === 'sunset' ? 'golden' : lightingPreset === 'cyberpunk' ? 'night' : 'day';
  const shots: ShotSpecV4[] = [];
  let cursor = 0;

  for (let i = 0; i < shotCount; i += 1) {
    const remainingShots = shotCount - i;
    const remainingFrames = totalFrames - cursor;
    const span = i === shotCount - 1 ? remainingFrames : Math.max(1, Math.round(remainingFrames / remainingShots));
    const end = cursor + span;
    shots.push({
      id: i + 1,
      name: labels[i] || `shot_${i + 1}`,
      a: cursor,
      b: end,
      light: i === shotCount - 1 && lightingPreset === 'anime-cel' ? 'golden' : baseLight,
      sceneType,
      vfxTheme,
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
  const keyframes: CameraRailKeyframe[] = [];
  const points = Math.max(2, Math.min(5, shotCount + 1));

  for (let i = 0; i < points; i += 1) {
    const frame = i === points - 1 ? totalFrames : Math.round((i / (points - 1)) * totalFrames);
    const ratio = i / (points - 1);
    const x = Number((-2.2 + ratio * 4.4).toFixed(2));
    const y = Number((1.3 + Math.sin(ratio * Math.PI) * (highEnergy ? 0.65 : 0.2)).toFixed(2));
    const z = Number((highEnergy ? 6.2 - Math.sin(ratio * Math.PI) * 1.4 : 5.6 - ratio * 0.7).toFixed(2));
    const dutchDeg = highEnergy ? Number((((i % 2 === 0 ? -1 : 1) * (3 + i))).toFixed(1)) : 0;
    const fov = highEnergy ? Math.round(44 - Math.sin(ratio * Math.PI) * 6) : 40;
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
    easing: highEnergy || sceneType === 'drama' ? 'quintic' : 'linear',
    trauma: highEnergy ? 0.45 : sceneType === 'drama' ? 0.15 : 0,
  };
}

function buildCuesAndMotions(
  characters: readonly CharacterSpecV4[],
  shots: readonly ShotSpecV4[],
  fps: number,
  sceneType: AnimeSceneType,
): { cues: DialogueCueV4[]; motionCues: MotionCueV4[] } {
  const highEnergy = sceneType === 'combat' || sceneType === 'action';
  const lines = highEnergy
    ? ['Stay sharp, movement ahead.', 'Here it comes!', 'Finish it now!', 'The field is clear.']
    : ['The light looks calm today.', 'Take a moment before we begin.', 'Everything is in place.', 'Until next time.'];
  const motions = highEnergy ? ['walk', 'dash', 'combat', 'jump'] : ['idle', 'walk', 'work', 'idle'];

  const cues: DialogueCueV4[] = [];
  const motionCues: MotionCueV4[] = [];

  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i];
    const startSec = Number((shot.a / fps).toFixed(2));
    const endSec = Number((shot.b / fps).toFixed(2));
    const span = endSec - startSec;
    const actor = characters[i % characters.length];

    motionCues.push({
      id: `m${i + 1}_${actor.id}`,
      actor: actor.id,
      motion: motions[i % motions.length],
      start: startSec,
      end: endSec,
    });

    if (span >= 1.2) {
      const cueStart = Number((startSec + Math.min(0.4, span * 0.12)).toFixed(2));
      const cueEnd = Number(Math.min(endSec - 0.15, cueStart + Math.min(2.6, span * 0.65)).toFixed(2));
      if (cueEnd > cueStart) {
        const line = lines[i % lines.length];
        cues.push({
          id: `c${i + 1}_${actor.id}`,
          speaker: actor.id,
          start: cueStart,
          end: cueEnd,
          text: line,
          subtitle: line,
        });
      }
    }
  }
  return { cues, motionCues };
}

function buildAssetQueries(
  prompt: string,
  profile: BiomeProfile,
  characters: readonly CharacterSpecV4[],
  sceneType: AnimeSceneType,
): AssetQuerySpecV4[] {
  const cleanPrompt = sanitizeQueryText(prompt);
  const queries: AssetQuerySpecV4[] = [
    {
      role: 'skybox_horizon',
      kind: 'skybox',
      query: sanitizeQueryText(profile.skyboxQuery),
      tags: ['skybox', String(profile.biome)],
    },
    {
      role: 'environment_backdrop',
      kind: 'backdrop',
      query: sanitizeQueryText(`${profile.envQuery} ${cleanPrompt.split(' ').slice(0, 5).join(' ')}`),
      tags: ['backdrop', String(profile.biome)],
    },
    {
      role: 'scene_bgm',
      kind: 'audio',
      query: sanitizeQueryText(sceneType === 'combat' || sceneType === 'action'
        ? `${profile.biome.replace(/_/g, ' ')} orchestral percussion action score`
        : `${profile.biome.replace(/_/g, ' ')} calm acoustic background music`),
      tags: ['bgm', String(sceneType)],
    },
    {
      role: 'scene_ambience',
      kind: 'audio',
      query: sanitizeQueryText(profile.ambienceQuery),
      tags: ['ambience', 'sfx'],
    },
  ];

  for (const ch of characters) {
    const cleanName = sanitizeQueryText(ch.name);
    queries.push({
      role: `character_${slugifyRole(ch.id, 'actor')}`,
      kind: 'character',
      query: sanitizeQueryText(`${cleanName} ${ch.species.replace(/_/g, ' ')} full body reference`),
      tags: ['character', String(ch.species)],
    });
    queries.push({
      role: `voice_${slugifyRole(ch.id, 'actor')}`,
      kind: 'voice',
      query: sanitizeQueryText(`${cleanName} voice dialogue cue`),
      tags: ['voice', ch.id],
    });
  }
  return queries;
}

/** Compile a free-form story prompt into a deterministic, validator-ready StorySpecV4. */
export function compilePromptToStorySpecV4(
  prompt: string,
  options: PromptToSpecOptions = {},
): StorySpecV4 {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('compilePromptToStorySpecV4 requires a non-empty prompt');
  }

  const fps = Number.isInteger(options.fps) && (options.fps || 0) > 0 ? Number(options.fps) : 24;
  const durationSeconds = resolveDurationSeconds(cleanPrompt, options.durationSeconds);
  const totalFrames = durationSeconds * fps;
  const presetId = typeof options.preset === 'string' ? options.preset.trim().toLowerCase() : '';
  const effectiveBiome = options.biome || (presetId === 'room' ? 'study_room' : undefined);
  const profile = resolveBiomeProfile(cleanPrompt, effectiveBiome);
  const sceneType = resolveSceneType(cleanPrompt, options.sceneType);
  const effectiveLightOverride = options.lightingPreset
    || ((presetId === 'product_shot' || presetId === 'logo_3d' || presetId === 'room') && !/\b(cyber|neon|midnight|night|sunset|dusk)\b/i.test(cleanPrompt)
      ? 'studio'
      : undefined);
  const lightingPreset = resolveLighting(cleanPrompt, profile, effectiveLightOverride);
  const effectiveVfxOverride = options.vfxTheme
    || ((presetId === 'product_shot' || presetId === 'logo_3d') ? 'none' : undefined);
  const vfxTheme = resolveVfxTheme(cleanPrompt, profile, sceneType, effectiveVfxOverride);
  const characters = extractCharacters(cleanPrompt, sceneType);
  const defaultShots = Math.min(
    totalFrames,
    durationSeconds >= 24 ? Math.min(6, Math.max(4, Math.floor(durationSeconds / 6))) : 4
  );
  const shotCount = Number.isInteger(options.shotCount) && (options.shotCount || 0) >= 1
    ? Math.min(totalFrames, Number(options.shotCount))
    : defaultShots;

  const stage = resolveStageKind(cleanPrompt, presetId, options.stage);
  const shots = buildShots(totalFrames, shotCount, sceneType, lightingPreset, vfxTheme, presetId || undefined);
  const cameraRail = buildCameraRail(totalFrames, sceneType, shotCount);
  const { cues, motionCues } = buildCuesAndMotions(characters, shots, fps, sceneType);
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
    || cleanPrompt.replace(/[.!?]+$/, '').slice(0, 72);

  const threlteStage: ThrelteStageSpec = {
    engine: stage,
    preset: lightingPreset,
    vfxTheme,
    environment: String(profile.biome),
    anamorphic: sceneType === 'combat' || sceneType === 'action' || sceneType === 'drama',
    bloomStrength: sceneType === 'combat' || sceneType === 'action' ? 0.65 : 0.4,
    dofFocus: 5.2,
    dofAperture: 0.0004,
    renderMode: 'manual',
  };

  return {
    title,
    version: '4.0',
    biome: profile.biome,
    sceneType,
    stage,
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
  };
}
