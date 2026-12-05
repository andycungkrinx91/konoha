/**
 * Creative environment, biome, lighting, VFX, and per-shot atmosphere
 * resolution for Yamanaka's universal 2D/3D Art & Animation compiler.
 */

import type {
  AnimeSceneType,
  BiomeKind,
  ThrelteLightingPreset,
  VfxThemeKind,
} from './story_schema';

export interface BiomeProfile {
  readonly biome: BiomeKind;
  readonly envQuery: string;
  readonly skyboxQuery: string;
  readonly ambienceQuery: string;
  readonly waterWakePhysics: boolean;
  readonly defaultVfx: VfxThemeKind;
  readonly defaultLight: ThrelteLightingPreset;
}

export interface DynamicShotVisuals {
  readonly sceneType: AnimeSceneType;
  readonly light: 'day' | 'golden' | 'night';
  readonly lightingPreset: ThrelteLightingPreset;
  readonly vfxTheme: VfxThemeKind;
}

export const AUTO_OVERRIDE_RE = /^(?:auto|prompt|prompt[-_\s]*driven|default)$/i;
const OUTDOOR_CONTEXT_RE = /\b(river|stream|brook|pond|lake|waterfall|ocean|sea|beach|meadow|forest|woods|garden|mountain|sky|afternoon|sunset|sunrise|dawn|dusk|sungai)\b/i;

/** Treat empty or 'auto'/'prompt-driven' override values as prompt-driven inference. */
export function normalizeAutoOption(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || AUTO_OVERRIDE_RE.test(trimmed)) return undefined;
  return trimmed;
}

export function sanitizeEnvironmentQuery(raw: string): string {
  return raw
    .replace(/\b2d\b/gi, '')
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const BIOME_RULES: readonly { readonly re: RegExp; readonly profile: BiomeProfile }[] = [
  {
    re: /\b(deserts?|dunes?|sand|oasis|canyons?|mesa|arid)\b/i,
    profile: {
      biome: 'desert_dunes',
      envQuery: 'desert sand dunes sandstone canyon horizon',
      skyboxQuery: 'golden desert sunset sky atmosphere panorama',
      ambienceQuery: 'desert wind sand ambient sound',
      waterWakePhysics: false,
      defaultVfx: 'dust_motes',
      defaultLight: 'sunset',
    },
  },
  {
    re: /\b(rivers?|streams?|brooks?|ponds?|lakes?|waterfalls?|meadows?|ducks?|ducklings?|bebek|sungai)\b/i,
    profile: {
      biome: 'river_meadow',
      envQuery: 'sunlit river bank meadow reeds water reflection',
      skyboxQuery: 'warm afternoon riverside sky clouds panorama',
      ambienceQuery: 'flowing river stream nature ambient sound',
      waterWakePhysics: true,
      defaultVfx: 'ambient',
      defaultLight: 'anime-cel',
    },
  },
  {
    re: /\b(ocean|sea|beach|coast|island|harbor|coral|wave)\b/i,
    profile: {
      biome: 'ocean_coast',
      envQuery: 'coastal ocean waves shoreline horizon spray',
      skyboxQuery: 'open sea sky clouds sun reflection panorama',
      ambienceQuery: 'rolling ocean surf seagulls ambient sound',
      waterWakePhysics: true,
      defaultVfx: 'ambient',
      defaultLight: 'anime-cel',
    },
  },
  {
    re: /\b(space|cosmos|galaxy|nebula|planet|orbit|starship|astronaut)\b/i,
    profile: {
      biome: 'space_cosmos',
      envQuery: 'deep space starfield glowing nebula planetary horizon',
      skyboxQuery: 'cosmic nebula starlight panorama',
      ambienceQuery: 'deep space resonant synth ambience',
      waterWakePhysics: false,
      defaultVfx: 'ambient',
      defaultLight: 'cyberpunk',
    },
  },
  {
    re: /\b(snow|winter|glaciers?|blizzards?|ice|alpine|mountains?|peaks?)\b/i,
    profile: {
      biome: 'snow_peaks',
      envQuery: 'alpine mountain peaks snow pine ridge mist',
      skyboxQuery: 'crisp alpine sky high clouds panorama',
      ambienceQuery: 'mountain wind crisp snow ambience',
      waterWakePhysics: false,
      defaultVfx: 'dust_motes',
      defaultLight: 'anime-cel',
    },
  },
  {
    re: /\b(forest|woods|jungle|cedar|bamboo|canopy|glade|tree)\b/i,
    profile: {
      biome: 'forest_glade',
      envQuery: 'ancient forest glade dappled sunlight canopy trees',
      skyboxQuery: 'sunlit forest canopy sky rays panorama',
      ambienceQuery: 'forest wind rustling leaves ambient sound',
      waterWakePhysics: false,
      defaultVfx: 'ambient',
      defaultLight: 'anime-cel',
    },
  },
  {
    re: /\b(rain|neon|alley|cyber|city|rooftop|skyscraper|midnight|storm)\b/i,
    profile: {
      biome: 'sky_tower',
      envQuery: 'rainy city rooftop skyline night lights',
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
      ambienceQuery: 'quiet room warm indoor ambience',
      waterWakePhysics: false,
      defaultVfx: 'dust_motes',
      defaultLight: 'studio',
    },
  },
  {
    re: /\b(village|bridge|shrine|courtyard|sakura|cherry|garden|town)\b/i,
    profile: {
      biome: 'village_bridge',
      envQuery: 'wooden bridge courtyard cherry trees lantern path',
      skyboxQuery: 'clear spring sunset clouds sky panorama',
      ambienceQuery: 'gentle courtyard breeze wind ambient sound',
      waterWakePhysics: false,
      defaultVfx: 'petals',
      defaultLight: 'sunset',
    },
  },
];

function buildPromptDrivenBiome(prompt: string): BiomeProfile {
  const words = sanitizeEnvironmentQuery(prompt).split(/\s+/).filter(Boolean).slice(0, 6).join(' ');
  const topic = words || 'scenic atmospheric world';
  return {
    biome: 'prompt_world',
    envQuery: `${topic} environment landscape`,
    skyboxQuery: `${topic} atmosphere sky panorama`,
    ambienceQuery: `${topic} ambient soundscape`,
    waterWakePhysics: /\b(river|water|ocean|sea|lake|pond|stream|sungai)\b/i.test(prompt),
    defaultVfx: 'ambient',
    defaultLight: 'anime-cel',
  };
}

export function resolveBiomeProfile(prompt: string, override?: BiomeKind): BiomeProfile {
  const normalized = normalizeAutoOption(override);
  if (normalized) {
    const matched = BIOME_RULES.find((r) => r.profile.biome === normalized);
    if (matched) return matched.profile;
    const clean = sanitizeEnvironmentQuery(normalized.replace(/_/g, ' '));
    return {
      biome: normalized as BiomeKind,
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
  return buildPromptDrivenBiome(prompt);
}

export function resolveSceneType(prompt: string, override?: AnimeSceneType): AnimeSceneType {
  const normalized = normalizeAutoOption(override);
  if (normalized) return normalized as AnimeSceneType;
  if (/\b(fight|battle|duel|clash|vs\.?|versus|ambush|strike|combat|sword|scythe|kunai)\b/i.test(prompt)) {
    return 'combat';
  }
  if (/\b(chase|dash|sprint|race|escape|leap|action|run|warrior|knight|fighter)\b/i.test(prompt)) return 'action';
  if (/\b(study|tea|classroom|library|reading|coffee|quiet)\b/i.test(prompt) && !OUTDOOR_CONTEXT_RE.test(prompt)) return 'study';
  if (/\b(drama|farewell|memory|storm|shadow|grief)\b/i.test(prompt)) return 'drama';
  if (/\b(talk|conversation|dialogue|meeting|chat)\b/i.test(prompt)) return 'dialogue';
  if (/\b(kakak|adik|beradik|siblings?|brother|sister|mother|father|parent|duck|duckling|bebek|sahabat|keluarga|friends?|boy\s+and\s+girl|girl\s+and\s+boy|daily|afternoon|morning|walk|journey|meadow|home)\b/i.test(prompt)) {
    return 'slice_of_life';
  }
  return 'ambient';
}

export function resolveLighting(prompt: string, profile: BiomeProfile, override?: ThrelteLightingPreset): ThrelteLightingPreset {
  const normalized = normalizeAutoOption(override);
  if (normalized) return normalized as ThrelteLightingPreset;
  if (/\b(cyber|neon|midnight|night|moon|noir|space|cosmos|galaxy)\b/i.test(prompt)) return 'cyberpunk';
  if (/\b(sunset|dusk|afternoon|sore|senja|golden|amber|crimson|dawn|warm)\b/i.test(prompt)) return 'sunset';
  if (/\b(study|indoor|studio|hall|office)\b/i.test(prompt) && !OUTDOOR_CONTEXT_RE.test(prompt)) return 'studio';
  return profile.defaultLight;
}

export function resolveVfxTheme(prompt: string, profile: BiomeProfile, sceneType: AnimeSceneType, override?: VfxThemeKind): VfxThemeKind {
  const normalized = normalizeAutoOption(override);
  if (normalized) return normalized as VfxThemeKind;
  if (/\b(rain|storm|monsoon|drizzle)\b/i.test(prompt)) return 'rain';
  if (/\b(fire|flame|ember|volcano|spark|explosion)\b/i.test(prompt)) return 'embers';
  if (/\b(chakra|jutsu|magic|spell|rune|seal|vortex|aura)\b/i.test(prompt)) return 'runic';
  if (/\b(sakura|petal|blossom|flower)\b/i.test(prompt)) return 'petals';
  if (/\b(dust|sand|desert|sunbeam|study)\b/i.test(prompt) && !OUTDOOR_CONTEXT_RE.test(prompt)) return 'dust_motes';
  if (sceneType === 'combat') return 'embers';
  return profile.defaultVfx;
}

export function resolveDynamicShotVisuals(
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
      : baseLight === 'sunset' ? ['day', 'golden', 'golden', 'golden'] : ['day', 'day', 'golden', 'golden'];
    const light = cycleLight[shotIndex % cycleLight.length];
    return {
      sceneType: shotIndex === shotCount - 1 && baseSceneType !== 'combat' ? 'ambient' : baseSceneType,
      light,
      lightingPreset: light === 'golden' ? 'sunset' : baseLight,
      vfxTheme: baseVfx,
    };
  }

  let sceneType: AnimeSceneType = baseSceneType;
  const isOutdoor = OUTDOOR_CONTEXT_RE.test(text);
  if (/\b(fight|battle|duel|clash|vs\.?|versus|ambush|sword|scythe|kunai)\b/.test(text)) {
    sceneType = 'combat';
  } else if (/\b(kamar|room|indoor|classroom|bookshelf|office)\b/.test(text) && !isOutdoor) {
    sceneType = 'indoor';
  } else if (/\b(sedih|kesepian|durhaka|melukai|penyesalan|hening|redup|merenung|tekad|sad|lonely|grief|farewell)\b/.test(text)) {
    sceneType = 'drama';
  } else if (/\b(kuliah|kampus|belajar|study|reading|library|adab|islam|hormat|student)\b/.test(text)) {
    sceneType = 'study';
  } else if (/\b(title\s*card|closing|epilogue|masjid|mosque|fade\s*out)\b/.test(text)) {
    sceneType = 'ambient';
  } else if (/\b(rumah|tersenyum|kasih|sayang|membantu|menemani|berdampingan|keluarga|family|home|walk|river|duck)\b/.test(text)) {
    sceneType = 'slice_of_life';
  }

  let light: 'day' | 'golden' | 'night' = baseLight === 'sunset' ? 'golden' : 'day';
  let lightingPreset: ThrelteLightingPreset = baseLight;
  if (/\b(senja|afternoon|sore|matahari\s+terbenam|sunset|hangat|warm|golden|siluet|masjid)\b/.test(text)) {
    light = 'golden';
    lightingPreset = 'sunset';
  } else if (/\b(redup|hening|malam|night|midnight|neon|cyber|dim|dingin|space|cosmos)\b/.test(text)) {
    light = 'night';
    lightingPreset = /\b(neon|cyber|midnight|space|cosmos)\b/.test(text) ? 'cyberpunk' : 'studio';
  } else if ((sceneType === 'indoor' || sceneType === 'study') && !isOutdoor) {
    lightingPreset = /\bkamar|indoor|studio\b/.test(text) ? 'studio' : 'anime-cel';
  } else if (shotIndex === shotCount - 1 && baseSceneType !== 'combat') {
    light = 'golden';
    lightingPreset = 'sunset';
  }

  let vfxTheme: VfxThemeKind = baseVfx;
  if (/\b(rain|hujan|storm|sedih|kesepian|redup)\b/.test(text)) {
    vfxTheme = 'rain';
  } else if (/\b(ember|sparks|fire|flame)\b/.test(text) || (sceneType === 'combat' && /\bsword|clash|strike\b/.test(text))) {
    vfxTheme = 'embers';
  } else if (/\b(petals|blossom|sakura|flower)\b/.test(text)) {
    vfxTheme = 'petals';
  } else if (/\b(kamar|ponsel|study|montage|montase|indoor)\b/.test(text) && !isOutdoor) {
    vfxTheme = 'dust_motes';
  }

  return { sceneType, light, lightingPreset, vfxTheme };
}
