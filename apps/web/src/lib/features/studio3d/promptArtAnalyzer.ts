/**
 * Deterministic prompt-to-visual-plan analyzer for Yamanaka 2D Studio.
 * Extracts subject category, color palette, monogram, and per-scene camera framing.
 */

export type PromptArtCategory =
  | 'stationery'
  | 'drinkware'
  | 'room'
  | 'logo'
  | 'character'
  | 'landscape'
  | 'tech_product'
  | 'sculptural_object';

export interface PromptArtPalette {
  bgTop: string;
  bgBottom: string;
  surfaceTop: string;
  surfaceBottom: string;
  primary: string;
  secondary: string;
  accent: string;
  highlight: string;
  shadow: string;
}

export interface PromptVisualPlan {
  prompt: string;
  preset: string;
  artStyle?: string;
  specCharacters?: ReadonlyArray<Record<string, unknown> | string>;
  category: PromptArtCategory;
  palette: PromptArtPalette;
  seed: number;
  monogram: string;
  subjects: {
    hasPen: boolean;
    hasBook: boolean;
    hasMug: boolean;
    hasBottle: boolean;
    hasSteam: boolean;
    hasCity: boolean;
    hasWater: boolean;
    hasNight: boolean;
    hasAnimeDuo: boolean;
  };
}

export interface ShotFraming {
  zoom: number;
  panX: number;
  panY: number;
  tiltRad: number;
  lightXRatio: number;
  rimAlpha: number;
}

const NINJA_EXPLICIT_RE = /\b(ninja|shinobi|konoha|naruto|sasuke|kakashi|hokage|kage|jonin|anbu|akatsuki|chunin|genin|sannin|sharingan|kunai|shuriken)\b/i;
const COMBAT_OR_ACTION_RE = /\b(fight|combat|battle|duel|clash|vs\.?|versus|ambush|strike|chase|dash|action|kunai|shuriken|jutsu)\b/i;
const NON_COMBAT_STORY_RE = /\b(family|keluarga|educational|education|lesson|lecture|school|classroom|teacher|guru|murid|siswa|pelajar|slice_of_life|dialogue|study|study_room|indoor|drama|ambient|dinner|home|parent|mother|father|ibu|ayah|kakak|adik|beradik|sibling|brother|sister)\b/i;
const NON_NINJA_SPECIES_RE = /^(?:human_apprentice|civilian|scholar|duckling|mother_duck|family|student|teacher)$/i;
const ANIME_CHARACTER_RE = /\b(kakak\s+beradik|kakak|adik|beradik|saudara|bersaudara|keluarga|sahabat|teman|pendekar|petarung|pahlawan|gadis|pemuda|anak|murid|guru|dosen|siswa|pelajar|ibu|ayah|orang\s*tua|sensei|shonen|shoujo|senpai|kouhai|character|mascot|hero|protagonist|girl|boy|sibling|siblings|brother|sister|twins|family|mother|father|mom|dad|parent|child|children|kid|kids|son|daughter|teacher|student|classmate|doctor|nurse|chef|villager|friends|duo|couple|knight|wizard|mage|robot|cat|kitten|fox|dragon|duck|duckling|bebek|bird|owl|swan|goose|penguin|rabbit|bunny|bear|dog|puppy|wolf|anime|manga|portrait|warrior|fighter|swordsman|idol|ninja|shinobi)\b/i;
const PRODUCT_SUBJECT_RE = /\b(pen|pencil|marker|mug|cup|coffee|tea|latte|bottle|flask|vase|perfume|tumbler|watch|phone|laptop|headphone|camera|speaker|shoe|sneaker|bag|ring|gem|crystal|car|mech|drone|logo|emblem|badge|monogram)\b/i;

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function shouldUseNinjaSpriteStage(
  prompt: string,
  preset?: string | null,
  explicitStage?: string | null,
  context?: { sceneType?: string | null; characters?: ReadonlyArray<unknown> }
): boolean {
  const cleanStage = String(explicitStage || '').trim().toLowerCase();
  if (cleanStage === 'art') return false;
  const cleanPreset = String(preset || '').trim().toLowerCase();
  if (cleanPreset === 'product_shot' || cleanPreset === 'room' || cleanPreset === 'logo_3d') {
    return cleanStage === 'sprite' && !context;
  }
  const cleanPrompt = String(prompt || '');
  const cleanScene = String(context?.sceneType || '').trim().toLowerCase();
  const hasNonNinjaCharacter = Array.isArray(context?.characters) && context.characters.some((c) => {
    if (!c || typeof c !== 'object') return false;
    const rec = c as Record<string, unknown>;
    return NON_NINJA_SPECIES_RE.test(String(rec.species || rec.role || ''));
  });
  if (cleanStage === 'sprite') {
    if (context && (hasNonNinjaCharacter || (!NINJA_EXPLICIT_RE.test(cleanPrompt) && NON_COMBAT_STORY_RE.test(`${cleanScene} ${cleanPrompt}`)))) {
      return false;
    }
    return true;
  }
  if (hasNonNinjaCharacter) return false;
  if (NON_COMBAT_STORY_RE.test(cleanScene) && !COMBAT_OR_ACTION_RE.test(cleanPrompt)) return false;
  return NINJA_EXPLICIT_RE.test(cleanPrompt) && (COMBAT_OR_ACTION_RE.test(`${cleanPrompt} ${cleanScene}`) || !NON_COMBAT_STORY_RE.test(cleanPrompt));
}

function detectCategory(
  prompt: string,
  preset: string,
  specCharacters?: ReadonlyArray<Record<string, unknown> | string>
): PromptArtCategory {
  const lower = prompt.toLowerCase();
  const hasChars = Array.isArray(specCharacters) && specCharacters.length > 0;
  if (ANIME_CHARACTER_RE.test(lower) && !PRODUCT_SUBJECT_RE.test(lower)) {
    return 'character';
  }
  if (preset !== 'product_shot' && preset !== 'logo_3d' && (hasChars || preset === 'character') && !PRODUCT_SUBJECT_RE.test(lower)) {
    return 'character';
  }
  if (/\b(pen|pencil|marker|brush|stylus|draw\s*book|sketch\s*book|sketchbook|notebook|journal|diary|book)\b/.test(lower)) {
    return 'stationery';
  }
  const isNonDrinkwareGlass = /\b(glass\s+eye|eye\s+glass|eyeglasses?|sunglass(?:es)?|magnifying\s+glass|hourglass|window\s+glass|stained\s+glass|glass\s+window|glass\s+door|glass\s+orb|glass\s+sphere|fiberglass)\b/.test(lower);
  if (/\b(mug|cup|coffee|tea|latte|bottle|flask|vase|perfume|tumbler|ceramic)\b/.test(lower) || (!isNonDrinkwareGlass && /\bglass\b/.test(lower))) {
    return 'drinkware';
  }
  if (preset === 'logo_3d' || /\b(logo|emblem|badge|monogram|crest|brand\s*mark|icon)\b/.test(lower)) {
    return 'logo';
  }
  if (preset === 'room' || /\b(room|bedroom|living\s*room|kitchen|cafe|library|office|classroom|interior|bookshelf|windows?|casement|skylight|balcony)\b/.test(lower)) {
    return 'room';
  }
  if (/\b(watch|phone|laptop|headphone|camera|speaker|shoe|sneaker|bag|ring|gem|crystal|car|mech|drone)\b/.test(lower)) {
    return 'tech_product';
  }
  if (preset === 'cinematic' || /\b(forest|mountain|ocean|river|city|skyline|cyberpunk|desert|sunset|night|space|galaxy|landscape|meadow|beach)\b/.test(lower)) {
    return 'landscape';
  }
  return 'sculptural_object';
}

function resolveColorPrimary(lower: string, seed: number): { primary: string; secondary: string; accent: string } {
  if (/\b(red|crimson|scarlet|ruby|vermilion|maroon)\b/.test(lower)) return { primary: '#dc2626', secondary: '#991b1b', accent: '#fca5a5' };
  if (/\b(blue|cobalt|navy|azure|sapphire|indigo)\b/.test(lower)) return { primary: '#2563eb', secondary: '#1e40af', accent: '#93c5fd' };
  if (/\b(green|emerald|sage|forest|mint|olive|jade)\b/.test(lower)) return { primary: '#16a34a', secondary: '#166534', accent: '#86efac' };
  if (/\b(gold|amber|yellow|mustard|honey|brass)\b/.test(lower)) return { primary: '#d97706', secondary: '#92400e', accent: '#fde68a' };
  if (/\b(purple|violet|lavender|plum|magenta)\b/.test(lower)) return { primary: '#7c3aed', secondary: '#5b21b6', accent: '#ddd6fe' };
  if (/\b(pink|rose|coral|blush|sakura)\b/.test(lower)) return { primary: '#e11d48', secondary: '#9f1239', accent: '#fbcfe8' };
  if (/\b(orange|terracotta|copper|rust|sunset)\b/.test(lower)) return { primary: '#ea580c', secondary: '#9a3412', accent: '#fed7aa' };
  if (/\b(white|ivory|cream|ceramic|porcelain|pearl)\b/.test(lower)) return { primary: '#f1f5f9', secondary: '#cbd5e1', accent: '#f8fafc' };
  if (/\b(black|obsidian|matte\s*black|charcoal|onyx|noir)\b/.test(lower)) return { primary: '#1e293b', secondary: '#0f172a', accent: '#94a3b8' };
  if (/\b(cyan|teal|aqua|turquoise|neon)\b/.test(lower)) return { primary: '#0891b2', secondary: '#155e75', accent: '#67e8f9' };
  const swatches = [
    { primary: '#2563eb', secondary: '#1d4ed8', accent: '#93c5fd' },
    { primary: '#d97706', secondary: '#b45309', accent: '#fde68a' },
    { primary: '#0d9488', secondary: '#115e59', accent: '#99f6e4' },
    { primary: '#db2777', secondary: '#9d174d', accent: '#fbcfe8' },
    { primary: '#4f46e5', secondary: '#3730a3', accent: '#c7d2fe' }
  ];
  return swatches[seed % swatches.length];
}

function buildPalette(lower: string, preset: string, seed: number): PromptArtPalette {
  const { primary, secondary, accent } = resolveColorPrimary(lower, seed);
  const isNight = /\b(night|midnight|cyber|neon|noir|dark|space|galaxy)\b/.test(lower);
  const isWarmWood = /\b(wood|wooden|oak|walnut|desk|warm|cozy|sunlit|golden|sunset|autumn)\b/.test(lower);
  const isStudioBright = preset === 'product_shot' || /\b(studio|bright|clean|minimalist|white\s*backdrop)\b/.test(lower);

  if (isNight) {
    return {
      bgTop: '#0b1024', bgBottom: '#1e1b4b', surfaceTop: '#1e293b', surfaceBottom: '#0f172a',
      primary, secondary, accent, highlight: '#f8fafc', shadow: 'rgba(2, 6, 23, 0.58)'
    };
  }
  if (isWarmWood || preset === 'room') {
    return {
      bgTop: '#f5efe6', bgBottom: '#e7dac6', surfaceTop: '#b07d52', surfaceBottom: '#7c5233',
      primary, secondary, accent, highlight: '#fffbeb', shadow: 'rgba(67, 38, 17, 0.34)'
    };
  }
  if (isStudioBright || preset === 'logo_3d') {
    return {
      bgTop: '#f4f6fa', bgBottom: '#dce3ee', surfaceTop: '#e8edf5', surfaceBottom: '#cbd5e1',
      primary, secondary, accent, highlight: '#ffffff', shadow: 'rgba(15, 23, 42, 0.24)'
    };
  }
  return {
    bgTop: '#e2e8f0', bgBottom: '#cbd5e1', surfaceTop: '#94a3b8', surfaceBottom: '#64748b',
    primary, secondary, accent, highlight: '#ffffff', shadow: 'rgba(15, 23, 42, 0.32)'
  };
}

function extractMonogram(prompt: string): string {
  const stop = new Set(['a', 'an', 'the', 'with', 'for', 'and', 'of', 'in', 'on', 'to', '3d', 'logo', 'emblem', 'badge', 'mark', 'brand']);
  const words = prompt.replace(/[^a-zA-Z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 0 && !stop.has(w.toLowerCase()));
  if (words.length >= 2) return `${words[0][0]}${words[1][0]}`.toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return 'KN';
}

export function analyzePromptVisuals(
  prompt: string,
  preset?: string | null,
  specCharacters?: ReadonlyArray<Record<string, unknown> | string>
): PromptVisualPlan {
  const cleanPrompt = String(prompt || '').trim() || 'Studio product composition';
  const cleanPreset = String(preset || '').trim().toLowerCase() || 'product_shot';
  const lower = cleanPrompt.toLowerCase();
  const seed = hashString(`${cleanPreset}:${lower}`);
  const category = detectCategory(cleanPrompt, cleanPreset, specCharacters);
  const palette = buildPalette(lower, cleanPreset, seed);

  return {
    prompt: cleanPrompt,
    preset: cleanPreset,
    ...(Array.isArray(specCharacters) && specCharacters.length > 0 ? { specCharacters } : {}),
    category,
    palette,
    seed,
    monogram: extractMonogram(cleanPrompt),
    subjects: {
      hasPen: /\b(pen|pencil|marker|stylus|brush)\b/.test(lower),
      hasBook: /\b(book|draw\s*book|sketch\s*book|sketchbook|notebook|journal|diary|pad)\b/.test(lower),
      hasMug: /\b(mug|cup|coffee|tea|latte)\b/.test(lower),
      hasBottle: /\b(bottle|flask|perfume|vase|tumbler)\b/.test(lower),
      hasSteam: /\b(hot|warm|coffee|tea|latte|steam)\b/.test(lower),
      hasCity: /\b(city|skyline|cyberpunk|rooftop|tower|street|neon)\b/.test(lower),
      hasWater: /\b(ocean|river|lake|sea|pond|waterfall|beach|water)\b/.test(lower),
      hasNight: /\b(night|midnight|moon|stars|space|galaxy|cyber|neon|noir)\b/.test(lower),
      hasAnimeDuo: /\b(kakak\s+beradik|beradik|kakak|adik|saudara|siblings?|brothers?|sisters?|twins?|duo|friends|sahabat|couple|family|keluarga|teacher|student|guru|murid|vs\.?|versus)\b/.test(lower)
    }
  };
}

export function resolveShotFraming(
  shotIndex = 0,
  shotName = '',
  category?: PromptArtCategory,
  cameraAngle = '',
  actionBeat = '',
  sceneType = ''
): ShotFraming {
  const context = `${shotName} ${cameraAngle} ${actionBeat} ${sceneType}`.toLowerCase();
  const idx = Math.abs(Math.floor(shotIndex)) % 6;
  const isCharacterScene = category === 'character';

  if (context.includes('over-the-shoulder') || context.includes('over the shoulder') || context.includes('reverse')) {
    return { zoom: isCharacterScene ? 1.15 : 1.24, panX: 0.08, panY: 0.03, tiltRad: 0.012, lightXRatio: 0.74, rimAlpha: 0.44 };
  }
  if (context.includes('low-angle') || context.includes('low angle')) {
    return { zoom: isCharacterScene ? 1.13 : 1.22, panX: -0.03, panY: -0.04, tiltRad: -0.025, lightXRatio: 0.55, rimAlpha: 0.52 };
  }
  if (context.includes('wide') || context.includes('establishing') || context.includes('pull-back') || context.includes('pull back')) {
    return { zoom: 1.02, panX: 0, panY: -0.01, tiltRad: 0, lightXRatio: 0.36, rimAlpha: 0.34 };
  }
  if (context.includes('macro') || context.includes('closeup') || context.includes('close-up') || context.includes('focus') || context.includes('detail') || context.includes('portrait') || (!cameraAngle && idx === 1)) {
    return isCharacterScene
      ? { zoom: 1.16, panX: 0.03, panY: 0.04, tiltRad: -0.015, lightXRatio: 0.72, rimAlpha: 0.44 }
      : { zoom: 1.38, panX: 0.09, panY: -0.02, tiltRad: -0.032, lightXRatio: 0.72, rimAlpha: 0.44 };
  }
  if (context.includes('three_quarter') || context.includes('three-quarter') || context.includes('angle') || context.includes('orbit') || context.includes('corner') || context.includes('tracking') || (!cameraAngle && idx === 2)) {
    return { zoom: isCharacterScene ? 1.11 : 1.2, panX: -0.07, panY: 0.02, tiltRad: 0.022, lightXRatio: 0.28, rimAlpha: 0.38 };
  }
  if (context.includes('rim') || context.includes('finale') || context.includes('clash') || context.includes('dynamic') || (!cameraAngle && idx === 3)) {
    return { zoom: isCharacterScene ? 1.17 : 1.28, panX: 0.04, panY: 0.02, tiltRad: -0.018, lightXRatio: 0.84, rimAlpha: 0.54 };
  }
  if (context.includes('flatlay') || context.includes('expression') || context.includes('ambient') || context.includes('shift') || (!cameraAngle && idx === 4)) {
    return { zoom: isCharacterScene ? 1.1 : 1.22, panX: -0.05, panY: 0.015, tiltRad: 0.016, lightXRatio: 0.65, rimAlpha: 0.46 };
  }
  if (context.includes('outro') || context.includes('epilogue') || context.includes('horizon') || context.includes('lockup') || (!cameraAngle && idx === 5)) {
    return { zoom: 1.07, panX: 0.02, panY: 0.01, tiltRad: -0.01, lightXRatio: 0.5, rimAlpha: 0.48 };
  }
  return { zoom: 1.04, panX: 0, panY: 0, tiltRad: 0, lightXRatio: 0.35, rimAlpha: 0.32 };
}
