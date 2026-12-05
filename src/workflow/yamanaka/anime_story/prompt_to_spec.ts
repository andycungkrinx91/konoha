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
  parseStructuredStoryboard,
  hasStructuredStoryboard,
  type ParsedStoryboardScene,
} from './storyboard_parser';

export {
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
  if (/\b(chase|dash|sprint|race|escape|leap|action|run|warrior|knight|fighter)\b/i.test(prompt)) return 'action';
  if (/\b(study|tea|classroom|library|reading|coffee|quiet)\b/i.test(prompt)) return 'study';
  if (/\b(drama|farewell|memory|storm|shadow|grief)\b/i.test(prompt)) return 'drama';
  if (/\b(talk|conversation|dialogue|meeting|chat)\b/i.test(prompt)) return 'dialogue';
  if (/\b(kakak|adik|beradik|siblings?|brother|sister|sahabat|keluarga|friends?|boy\s+and\s+girl|girl\s+and\s+boy|daily|afternoon|morning|walk|journey|meadow)\b/i.test(prompt)) {
    return 'slice_of_life';
  }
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

interface DynamicShotVisuals {
  readonly sceneType: AnimeSceneType;
  readonly light: 'day' | 'golden' | 'night';
  readonly lightingPreset: ThrelteLightingPreset;
  readonly vfxTheme: VfxThemeKind;
}

function resolveDynamicShotVisuals(
  shotText: string,
  baseSceneType: AnimeSceneType,
  baseLight: ThrelteLightingPreset,
  baseVfx: VfxThemeKind,
  shotIndex: number,
  shotCount: number
): DynamicShotVisuals {
  const text = String(shotText || '').toLowerCase();
  if (!text.trim()) {
    const cycleLight: Array<'day' | 'golden' | 'night'> = baseSceneType === 'drama'
      ? ['day', 'night', 'golden', 'golden']
      : ['day', 'day', 'golden', 'golden'];
    const light = cycleLight[shotIndex % cycleLight.length];
    return {
      sceneType: shotIndex === shotCount - 1 && baseSceneType !== 'combat' ? 'ambient' : baseSceneType,
      light,
      lightingPreset: light === 'golden' ? 'sunset' : baseLight,
      vfxTheme: baseVfx,
    };
  }

  let sceneType: AnimeSceneType = baseSceneType;
  if (/\b(fight|battle|duel|clash|vs\.?|versus|ambush|sword|scythe|kunai)\b/.test(text)) {
    sceneType = 'combat';
  } else if (/\b(kamar|room|indoor|ponsel|phone|desk|office|modern)\b/.test(text)) {
    sceneType = 'indoor';
  } else if (/\b(sedih|kesepian|durhaka|melukai|penyesalan|hening|redup|merenung|tekad|sad|lonely|grief|farewell)\b/.test(text)) {
    sceneType = 'drama';
  } else if (/\b(kuliah|kampus|belajar|study|reading|library|adab|islam|hormat|student)\b/.test(text)) {
    sceneType = 'study';
  } else if (/\b(title\s*card|closing|epilogue|masjid|mosque|fade\s*out)\b/.test(text)) {
    sceneType = 'ambient';
  } else if (/\b(rumah|tersenyum|kasih|sayang|membantu|menemani|berdampingan|keluarga|family|home|walk)\b/.test(text)) {
    sceneType = 'slice_of_life';
  }

  let light: 'day' | 'golden' | 'night' = 'day';
  let lightingPreset: ThrelteLightingPreset = baseLight;
  if (/\b(senja|matahari\s+terbenam|sunset|hangat|warm|golden|siluet|masjid)\b/.test(text)) {
    light = 'golden';
    lightingPreset = 'sunset';
  } else if (/\b(redup|hening|malam|night|midnight|neon|cyber|dim|dingin)\b/.test(text)) {
    light = 'night';
    lightingPreset = /\b(neon|cyber|midnight)\b/.test(text) ? 'cyberpunk' : 'studio';
  } else if (sceneType === 'indoor' || sceneType === 'study') {
    lightingPreset = /\bkamar|indoor|studio\b/.test(text) ? 'studio' : 'anime-cel';
  } else if (shotIndex === shotCount - 1 && baseSceneType !== 'combat') {
    light = 'golden';
    lightingPreset = 'sunset';
  }

  let vfxTheme: VfxThemeKind = baseVfx;
  if (/\b(rain|hujan|storm|sedih|kesepian|redup)\b/.test(text)) {
    vfxTheme = 'rain';
  } else if (/\b(senja|tekad|determination|ember|sparks)\b/.test(text)) {
    vfxTheme = sceneType === 'combat' ? 'embers' : 'petals';
  } else if (/\b(hangat|kasih|masjid|keluarga|hormat|petals|blossom)\b/.test(text)) {
    vfxTheme = 'petals';
  } else if (/\b(kamar|ponsel|study|montage|montase|indoor)\b/.test(text)) {
    vfxTheme = 'dust_motes';
  }

  return { sceneType, light, lightingPreset, vfxTheme };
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
  // Smoothly scale from 6 scenes at 36s up to 40 scenes at 90s+.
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
  const presetLabels = preset ? PRESET_SHOT_LABELS[preset] : undefined;
  const labels = presetLabels
    || (highEnergy
      ? ['establishing_approach', 'ambush_confrontation', 'clash_exchange', 'climax_finisher', 'aftermath_resolve', 'epilogue_horizon']
      : ['establishing_space', 'character_focus', 'shared_exchange', 'closing_beat', 'gentle_outro', 'final_stillness']);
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
  const keyframes: CameraRailKeyframe[] = [];
  const points = Math.max(2, Math.min(24, shotCount + 1));

  for (let i = 0; i < points; i += 1) {
    const frame = i === points - 1 ? totalFrames : Math.round((i / (points - 1)) * totalFrames);
    const ratio = i / (points - 1);
    const x = Number((-2.2 + ratio * 4.4).toFixed(2));
    const y = Number((1.3 + Math.sin(ratio * Math.PI) * (highEnergy ? 0.65 : 0.2)).toFixed(2));
    const z = Number((highEnergy ? 6.2 - Math.sin(ratio * Math.PI) * 1.4 : 5.6 - ratio * 0.7).toFixed(2));
    const dutchDeg = highEnergy ? Number((((i % 2 === 0 ? -1 : 1) * (3 + (i % 5)))).toFixed(1)) : 0;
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
      const leadOffset = Math.min(0.35, span * 0.1);
      const cueStart = Number(Math.max(prevCueEnd + 0.02, startSec + leadOffset).toFixed(2));
      const maxCueLen = explicitNarration ? Math.max(1.2, span - 0.15) : Math.min(2.6, span * 0.65);
      const cueEnd = Number(Math.min(endSec - 0.05, cueStart + maxCueLen).toFixed(2));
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
  const cleanPrompt = sanitizeQueryText(prompt);
  const queries: StoryAssetQuerySpec[] = [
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
  const explicitPreset = typeof options.preset === 'string' ? options.preset.trim().toLowerCase() : '';
  const presetId = resolveEffectivePreset(cleanPrompt, explicitPreset || undefined);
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
