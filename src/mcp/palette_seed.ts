/**
 * src/mcp/palette_seed.ts — Seeded palette and font seed source for Jonin builds.
 *
 * One project name must always render the same design tokens, and two projects must
 * never render the same generic shell. Every value here is derived from the seed
 * through a deterministic PRNG, never `Math.random()`.
 */
'use strict';

/**
 * Deterministic 32-bit PRNG (mulberry32) over an FNV-1a seed hash.
 */
export function createSeededRandom(seed: string): () => number {
  let h = 2166136261 >>> 0;
  const text = String(seed || 'konoha');
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  let state = h >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Hue harmonies, in OKLCH degrees, keyed to a base hue. The 4th stop is the accent. */
type PaletteHarmony = 'split-complementary' | 'triadic' | 'analogous-accent' | 'duotone' | 'cinematic' | 'mineral';

const HARMONY_OFFSETS: Record<PaletteHarmony, readonly [number, number, number, number]> = {
  'split-complementary': [0, 152, 208, 28],
  triadic: [0, 122, 238, 62],
  'analogous-accent': [0, 26, 52, 184],
  duotone: [0, 14, 188, 206],
  cinematic: [0, 34, 198, 16],
  mineral: [0, 10, 172, 190]
};

interface PaletteMood {
  readonly name: string;
  /** Base hue window in OKLCH degrees; wraps when start > end. */
  readonly hue: readonly [number, number];
  readonly harmony: PaletteHarmony;
  readonly chroma: readonly [number, number];
  readonly lightness: readonly [number, number];
  /** Extra chroma on the accent stop, so the palette has one deliberate focal colour. */
  readonly accentBoost: number;
}

/**
 * Curated editorial/artistic mood families. The windows stay out of the indigo-violet
 * band that produces generic purple-to-blue AI gradients.
 */
const PALETTE_MOODS: readonly PaletteMood[] = [
  { name: 'ember-editorial', hue: [12, 30], harmony: 'cinematic', chroma: [0.15, 0.21], lightness: [0.54, 0.7], accentBoost: 0.03 },
  { name: 'saffron-noir', hue: [36, 54], harmony: 'analogous-accent', chroma: [0.14, 0.19], lightness: [0.6, 0.76], accentBoost: 0.02 },
  { name: 'clay-muse', hue: [18, 34], harmony: 'duotone', chroma: [0.09, 0.14], lightness: [0.5, 0.64], accentBoost: 0.05 },
  { name: 'oxblood-couture', hue: [346, 358], harmony: 'split-complementary', chroma: [0.13, 0.2], lightness: [0.42, 0.58], accentBoost: 0.04 },
  { name: 'jade-mineral', hue: [148, 170], harmony: 'mineral', chroma: [0.09, 0.15], lightness: [0.46, 0.66], accentBoost: 0.05 },
  { name: 'teal-kinetic', hue: [176, 194], harmony: 'triadic', chroma: [0.12, 0.17], lightness: [0.52, 0.7], accentBoost: 0.03 },
  { name: 'glacier-chrome', hue: [196, 214], harmony: 'split-complementary', chroma: [0.1, 0.15], lightness: [0.56, 0.74], accentBoost: 0.04 },
  { name: 'moss-archive', hue: [96, 132], harmony: 'analogous-accent', chroma: [0.1, 0.16], lightness: [0.44, 0.62], accentBoost: 0.05 },
  { name: 'terracotta-atelier', hue: [16, 32], harmony: 'duotone', chroma: [0.11, 0.16], lightness: [0.48, 0.64], accentBoost: 0.04 },
  { name: 'cobalt-harbor', hue: [208, 226], harmony: 'cinematic', chroma: [0.12, 0.18], lightness: [0.5, 0.68], accentBoost: 0.03 },
  { name: 'liquorice-gold', hue: [60, 78], harmony: 'split-complementary', chroma: [0.11, 0.17], lightness: [0.58, 0.76], accentBoost: 0.04 },
  { name: 'arctic-rose', hue: [352, 8], harmony: 'triadic', chroma: [0.1, 0.16], lightness: [0.56, 0.72], accentBoost: 0.05 }
];

/** OKLCH -> sRGB hex. Out-of-gamut channels clip; the mood windows stay inside gamut. */
function oklchToHex(lightness: number, chroma: number, hueDegrees: number): string {
  const radians = (hueDegrees * Math.PI) / 180;
  const a = chroma * Math.cos(radians);
  const b = chroma * Math.sin(radians);
  const lRoot = lightness + 0.3963377774 * a + 0.2158037573 * b;
  const mRoot = lightness - 0.1055613458 * a - 0.0638541728 * b;
  const sRoot = lightness - 0.0894841775 * a - 1.291485548 * b;
  const lms = [lRoot ** 3, mRoot ** 3, sRoot ** 3];
  const linear = [
    4.0767416621 * lms[0] - 3.3077115913 * lms[1] + 0.2309699292 * lms[2],
    -1.2684380046 * lms[0] + 2.6097574011 * lms[1] - 0.3413193965 * lms[2],
    -0.0041960863 * lms[0] - 0.7034186147 * lms[1] + 1.707614701 * lms[2]
  ];
  const channels = linear.map((value) => {
    const clamped = Math.min(1, Math.max(0, value));
    const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, encoded)) * 255).toString(16).padStart(2, '0');
  });
  return `#${channels.join('')}`;
}

function wrapHue(value: number): number {
  return ((value % 360) + 360) % 360;
}

/** Hue window draw that survives windows which wrap past 360 degrees. */
function drawHue(random: () => number, range: readonly [number, number]): number {
  const span = range[0] <= range[1] ? range[1] - range[0] : 360 - range[0] + range[1];
  return wrapHue(range[0] + random() * span);
}

function drawInRange(random: () => number, range: readonly [number, number]): number {
  return range[0] + random() * (range[1] - range[0]);
}

/**
 * The purple/indigo/violet/fuchsia band (234-338 deg) is strictly prohibited across
 * Jonin palettes. Any stop landing there is rotated into warm or cool non-purple hues.
 */
const PURPLE_SLOP_MIN = 234;
const PURPLE_SLOP_MAX = 338;

function avoidIndigoSlop(hue: number): number {
  const h = wrapHue(hue);
  return h >= PURPLE_SLOP_MIN && h <= PURPLE_SLOP_MAX
    ? wrapHue(PURPLE_SLOP_MAX + 8 + ((h - PURPLE_SLOP_MIN) % 64))
    : h;
}

/** sRGB hue and saturation of a rendered hex, in degrees. */
function hexHueDegrees(hex: string): { hue: number; saturation: number; delta: number } {
  const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const max = Math.max(...channels);
  const min = Math.min(...channels);
  const delta = max - min;
  if (delta === 0) return { hue: 0, saturation: 0, delta: 0 };
  let hue: number;
  if (max === channels[0]) hue = ((channels[1] - channels[2]) / delta) % 6;
  else if (max === channels[1]) hue = (channels[2] - channels[0]) / delta + 2;
  else hue = (channels[0] - channels[1]) / delta + 4;
  const lightness = (max + min) / 2;
  const saturation = delta / Math.max(0.0001, 1 - Math.abs(2 * lightness - 1));
  return { hue: wrapHue(hue * 60), saturation, delta };
}

/** Rotate an OKLCH hue until the rendered sRGB colour leaves the banned purple band. */
function renderOutsideIndigoSlop(lightness: number, chroma: number, hue: number): string {
  let candidateHue = avoidIndigoSlop(hue);
  let hex = oklchToHex(lightness, chroma, candidateHue);
  for (let attempt = 0; attempt < 14; attempt += 1) {
    const rendered = hexHueDegrees(hex);
    const inBand =
      rendered.hue >= PURPLE_SLOP_MIN &&
      rendered.hue <= PURPLE_SLOP_MAX &&
      rendered.saturation >= 0.18 &&
      rendered.delta >= 0.05;
    if (!inBand) return hex;
    candidateHue = avoidIndigoSlop(wrapHue(candidateHue + 28));
    hex = oklchToHex(lightness, chroma, candidateHue);
  }
  return oklchToHex(lightness, Math.min(chroma, 0.14), 38);
}

export interface GradientPaletteMoodInfo {
  readonly name: string;
  readonly harmony: PaletteHarmony;
}

/**
 * Four-stop artistic palette from a seeded mood family and harmony. Same seed, same
 * palette; different seeds vary family, base hue, chroma and lightness.
 */
export function generateGradientPalette(seed = 'konoha'): {
  colors: [string, string, string, string];
  mood: GradientPaletteMoodInfo;
} {
  const random = createSeededRandom(`${seed}:palette`);
  const mood = PALETTE_MOODS[Math.floor(random() * PALETTE_MOODS.length)] || PALETTE_MOODS[0];
  const baseHue = avoidIndigoSlop(drawHue(random, mood.hue));
  const offsets = HARMONY_OFFSETS[mood.harmony];
  const seen = new Set<string>();
  const colors: string[] = [];
  for (let index = 0; index < 4; index += 1) {
    let chroma = drawInRange(random, mood.chroma) + (index === 3 ? mood.accentBoost : 0);
    let hue = avoidIndigoSlop(wrapHue(baseHue + offsets[index]));
    let lightness = drawInRange(random, mood.lightness);
    let hex = renderOutsideIndigoSlop(lightness, chroma, hue);
    // Nudge until the stop is unique inside the palette; a repeated stop makes the
    // 4-stop gradient collapse into a 2- or 3-stop shell.
    for (let attempt = 0; attempt < 8 && seen.has(hex); attempt += 1) {
      hue = avoidIndigoSlop(wrapHue(hue + 9 + attempt * 3));
      lightness = Math.min(0.8, lightness + 0.04);
      chroma = Math.min(0.24, chroma + 0.01);
      hex = renderOutsideIndigoSlop(lightness, chroma, hue);
    }
    seen.add(hex);
    colors.push(hex);
  }
  return {
    colors: [colors[0], colors[1], colors[2], colors[3]],
    mood: { name: mood.name, harmony: mood.harmony }
  };
}

/** Mood family names, exported for skills, docs, and tests. */
export const PALETTE_MOOD_NAMES: readonly string[] = PALETTE_MOODS.map((mood) => mood.name);