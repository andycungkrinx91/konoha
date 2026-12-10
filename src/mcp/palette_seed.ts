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

/** Analogous hue harmonies, in OKLCH degrees, keyed to a base hue (span <= 45 deg). */
type PaletteHarmony = 'analogous-tight' | 'analogous-warm' | 'analogous-step' | 'analogous-soft';

const HARMONY_OFFSETS: Record<PaletteHarmony, readonly [number, number, number, number]> = {
  'analogous-tight': [0, 7, 14, 21],
  'analogous-warm': [0, 8, 17, 26],
  'analogous-step': [0, 9, 18, 28],
  'analogous-soft': [0, 6, 13, 22]
};

interface PaletteMood {
  readonly name: string;
  /** Base hue window in OKLCH degrees; strictly outside banned bands. */
  readonly hue: readonly [number, number];
  readonly bandLimit: readonly [number, number];
  readonly harmony: PaletteHarmony;
  readonly lightChroma: readonly [number, number];
  readonly darkChroma: readonly [number, number];
}

/**
 * Curated editorial/artistic mood families. Strictly outside purple/indigo/blue/pink
 * (234-355 deg), neon cyan (185-215 deg, C > 0.14), and electric lime.
 */
const PALETTE_MOODS: readonly PaletteMood[] = [
  { name: 'ember-editorial', hue: [16, 30], bandLimit: [14, 94], harmony: 'analogous-warm', lightChroma: [0.08, 0.122], darkChroma: [0.055, 0.092] },
  { name: 'terracotta-atelier', hue: [24, 40], bandLimit: [14, 94], harmony: 'analogous-tight', lightChroma: [0.075, 0.118], darkChroma: [0.05, 0.088] },
  { name: 'clay-muse', hue: [34, 52], bandLimit: [14, 94], harmony: 'analogous-soft', lightChroma: [0.065, 0.112], darkChroma: [0.045, 0.085] },
  { name: 'saffron-noir', hue: [48, 66], bandLimit: [14, 94], harmony: 'analogous-step', lightChroma: [0.08, 0.124], darkChroma: [0.055, 0.092] },
  { name: 'warm-bronze', hue: [58, 76], bandLimit: [14, 94], harmony: 'analogous-tight', lightChroma: [0.07, 0.115], darkChroma: [0.05, 0.088] },
  { name: 'liquorice-gold', hue: [72, 90], bandLimit: [14, 94], harmony: 'analogous-soft', lightChroma: [0.07, 0.115], darkChroma: [0.05, 0.085] },
  { name: 'olive-parchment', hue: [104, 122], bandLimit: [102, 180], harmony: 'analogous-tight', lightChroma: [0.055, 0.095], darkChroma: [0.04, 0.075] },
  { name: 'moss-archive', hue: [124, 142], bandLimit: [102, 180], harmony: 'analogous-soft', lightChroma: [0.055, 0.098], darkChroma: [0.04, 0.078] },
  { name: 'forest-mineral', hue: [144, 160], bandLimit: [102, 180], harmony: 'analogous-warm', lightChroma: [0.06, 0.105], darkChroma: [0.045, 0.082] },
  { name: 'jade-mineral', hue: [154, 170], bandLimit: [102, 180], harmony: 'analogous-tight', lightChroma: [0.065, 0.112], darkChroma: [0.045, 0.085] },
  { name: 'seafoam-slate', hue: [162, 178], bandLimit: [102, 180], harmony: 'analogous-step', lightChroma: [0.06, 0.105], darkChroma: [0.045, 0.08] },
  { name: 'cinnabar-sand', hue: [18, 34], bandLimit: [14, 94], harmony: 'analogous-step', lightChroma: [0.075, 0.12], darkChroma: [0.05, 0.09] }
];

function hexToRgbChannels(hex: string): [number, number, number] {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16)
  ];
}

/** sRGB hex -> OKLCH (L in 0..1, C >= 0, H in 0..360). */
export function hexToOklch(hex: string): { l: number; c: number; h: number } {
  const [r8, g8, b8] = hexToRgbChannels(hex);
  const toLin = (v: number): number => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lr = toLin(r8);
  const lg = toLin(g8);
  const lb = toLin(b8);
  const l_ = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m_ = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s_ = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const l = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const b = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  const c = Math.hypot(a, b);
  const h = c < 1e-5 ? 0 : wrapHue((Math.atan2(b, a) * 180) / Math.PI);
  return { l, c, h };
}

/** OKLCH -> sRGB hex. Out-of-gamut channels clip; stop generator verifies round-trip. */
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
 * Banned hues: purple/indigo/violet/magenta/hot pink (234-355 deg),
 * high-chroma cyan (185-215 deg), and SaaS blue neighbors.
 */
const BANNED_HUE_MIN = 234;
const BANNED_HUE_MAX = 355;

function clampSafeHue(hue: number, bandLimit: readonly [number, number]): number {
  const wrapped = wrapHue(hue);
  if (wrapped >= BANNED_HUE_MIN && wrapped <= BANNED_HUE_MAX) return bandLimit[0];
  return Math.max(bandLimit[0], Math.min(bandLimit[1], wrapped));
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

function isBannedRenderedHex(hex: string, maxChroma: number): boolean {
  const hsl = hexHueDegrees(hex);
  const ok = hexToOklch(hex);
  if (ok.c > maxChroma + 0.002) return true;
  if (ok.c >= 0.035 && ok.h >= BANNED_HUE_MIN && ok.h <= BANNED_HUE_MAX) return true;
  if (hsl.saturation >= 0.18 && hsl.delta >= 0.05 && hsl.hue >= BANNED_HUE_MIN && hsl.hue <= BANNED_HUE_MAX) return true;
  if (hsl.saturation >= 0.45 && hsl.delta >= 0.15 && hsl.hue >= 210 && hsl.hue < BANNED_HUE_MIN) return true;
  if (ok.h >= 185 && ok.h <= 215 && ok.c > 0.14) return true;
  return false;
}

/**
 * Render an OKLCH stop into sRGB hex, tightening chroma if needed so sRGB gamut
 * clipping never distorts lightness monotonicity or exceeds the mode chroma cap.
 */
function renderSafeOklchStop(
  targetL: number,
  targetC: number,
  targetH: number,
  maxChroma: number,
  bandLimit: readonly [number, number],
  centerHue: number
): { hex: string; oklch: { l: number; c: number; h: number } } {
  const safeH = clampSafeHue(targetH, bandLimit);
  let chroma = Math.min(targetC, maxChroma);
  let hex = oklchToHex(targetL, chroma, safeH);
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const actual = hexToOklch(hex);
    const lDrift = Math.abs(actual.l - targetL);
    const hDiff = Math.abs(((actual.h - centerHue + 540) % 360) - 180);
    if (!isBannedRenderedHex(hex, maxChroma) && lDrift <= 0.012 && actual.c <= maxChroma && hDiff <= 21) {
      return { hex, oklch: actual };
    }
    if (hDiff > 21) {
      hex = oklchToHex(targetL, chroma, centerHue);
    } else {
      chroma = Math.max(0.025, chroma * 0.84);
      hex = oklchToHex(targetL, chroma, safeH);
    }
  }
  const fallbackHex = oklchToHex(targetL, Math.min(0.04, maxChroma), centerHue);
  return { hex: fallbackHex, oklch: hexToOklch(fallbackHex) };
}

function buildModeStops(
  random: () => number,
  baseHue: number,
  mood: PaletteMood,
  mode: 'light' | 'dark'
): { colors: [string, string, string, string]; oklch: [string, string, string, string] } {
  const maxChroma = mode === 'light' ? 0.128 : 0.098;
  const chromaRange = mode === 'light' ? mood.lightChroma : mood.darkChroma;
  const offsets = HARMONY_OFFSETS[mood.harmony];
  const direction = baseHue + offsets[3] > mood.bandLimit[1] ? -1 : 1;
  const centerHue = clampSafeHue(baseHue + direction * (offsets[3] / 2), mood.bandLimit);
  const ascending = random() >= 0.5;
  const baseL = mode === 'light'
    ? (ascending ? 0.42 + random() * 0.03 : 0.83 + random() * 0.03)
    : (ascending ? 0.21 + random() * 0.02 : 0.62 + random() * 0.02);
  const stepL = mode === 'light' ? 0.135 + random() * 0.01 : 0.132 + random() * 0.008;
  const seen = new Set<string>();
  const colors: string[] = [];
  const oklchStrings: string[] = [];

  for (let index = 0; index < 4; index += 1) {
    const targetL = ascending ? baseL + index * stepL : baseL - index * stepL;
    let hue = clampSafeHue(baseHue + direction * offsets[index], mood.bandLimit);
    let chroma = Math.min(maxChroma, drawInRange(random, chromaRange));
    let rendered = renderSafeOklchStop(targetL, chroma, hue, maxChroma, mood.bandLimit, centerHue);
    for (let retry = 0; retry < 6 && seen.has(rendered.hex); retry += 1) {
      hue = clampSafeHue(baseHue + direction * (offsets[index] * 0.5 + retry * 2), mood.bandLimit);
      chroma = Math.max(0.03, chroma - 0.008);
      rendered = renderSafeOklchStop(targetL, chroma, hue, maxChroma, mood.bandLimit, centerHue);
    }
    seen.add(rendered.hex);
    colors.push(rendered.hex);
    oklchStrings.push(`oklch(${rendered.oklch.l.toFixed(3)} ${rendered.oklch.c.toFixed(3)} ${rendered.oklch.h.toFixed(1)})`);
  }

  return {
    colors: [colors[0], colors[1], colors[2], colors[3]],
    oklch: [oklchStrings[0], oklchStrings[1], oklchStrings[2], oklchStrings[3]]
  };
}

function mixHexToRgba(baseHex: string, tintHex: string, tintWeight: number, alpha: number): string {
  const [br, bg, bb] = hexToRgbChannels(baseHex);
  const [tr, tg, tb] = hexToRgbChannels(tintHex);
  const w = Math.max(0, Math.min(1, tintWeight));
  const r = Math.max(1, Math.min(254, Math.round(br * (1 - w) + tr * w)));
  const g = Math.max(1, Math.min(254, Math.round(bg * (1 - w) + tg * w)));
  const b = Math.max(1, Math.min(254, Math.round(bb * (1 - w) + tb * w)));
  return `rgba(${r},${g},${b},${alpha})`;
}

function buildModeThemeTokens(
  baseHue: number,
  stops: { colors: [string, string, string, string]; oklch: [string, string, string, string] },
  mode: 'light' | 'dark'
): PaletteModeTokens {
  const isLight = mode === 'light';
  const bgRaw = oklchToHex(isLight ? 0.962 : 0.165, isLight ? 0.014 : 0.018, baseHue);
  const bg = bgRaw === '#ffffff' ? '#f7f4f0' : bgRaw === '#000000' ? '#12100e' : bgRaw;
  const text = oklchToHex(isLight ? 0.18 : 0.945, isLight ? 0.018 : 0.012, baseHue);
  const [tr, tg, tb] = hexToRgbChannels(text);
  const [br, bgG, bb] = hexToRgbChannels(bg);
  const glassBg = mixHexToRgba(bg, stops.colors[0], isLight ? 0.12 : 0.16, isLight ? 0.78 : 0.76);
  const glassBorder = `rgba(${tr},${tg},${tb},${isLight ? 0.15 : 0.18})`;
  const glassHighlight = isLight
    ? `rgba(${Math.min(254, br + 6)},${Math.min(254, bgG + 6)},${Math.min(254, bb + 6)},0.72)`
    : `rgba(${Math.min(254, tr)},${Math.min(254, tg)},${Math.min(254, tb)},0.22)`;
  const headerScrolledBg = `rgba(${br},${bgG},${bb},0.92)`;
  return {
    colors: stops.colors,
    oklch: stops.oklch,
    bg,
    text,
    glassBg,
    glassBorder,
    glassHighlight,
    glassBlur: isLight ? '20px' : '24px',
    headerScrolledBg,
    headerScrolledFg: text
  };
}

export interface GradientPaletteMoodInfo {
  readonly name: string;
  readonly harmony: PaletteHarmony;
}

export interface PaletteModeTokens {
  readonly colors: [string, string, string, string];
  readonly oklch: [string, string, string, string];
  readonly bg: string;
  readonly text: string;
  readonly glassBg: string;
  readonly glassBorder: string;
  readonly glassHighlight: string;
  readonly glassBlur: string;
  readonly headerScrolledBg: string;
  readonly headerScrolledFg: string;
}

export interface DualModeGradientPalette {
  readonly colors: [string, string, string, string];
  readonly light: PaletteModeTokens;
  readonly dark: PaletteModeTokens;
  readonly mood: GradientPaletteMoodInfo;
  readonly baseHue: number;
}

/**
 * Generates a dual-mode (light & dark) 4-stop analogous OKLCH palette from a single
 * hue family, re-tuned per mode with strict chroma caps and monotonic lightness.
 */
export function generateDualModeGradientPalette(seed = 'konoha'): DualModeGradientPalette {
  const random = createSeededRandom(`${seed}:palette`);
  const mood = PALETTE_MOODS[Math.floor(random() * PALETTE_MOODS.length)] || PALETTE_MOODS[0];
  const baseHue = clampSafeHue(drawHue(random, mood.hue), mood.bandLimit);
  const lightStops = buildModeStops(random, baseHue, mood, 'light');
  const darkStops = buildModeStops(random, baseHue, mood, 'dark');
  const light = buildModeThemeTokens(baseHue, lightStops, 'light');
  const dark = buildModeThemeTokens(baseHue, darkStops, 'dark');
  return {
    colors: light.colors,
    light,
    dark,
    mood: { name: mood.name, harmony: mood.harmony },
    baseHue: Math.round(baseHue * 10) / 10
  };
}

/**
 * Backwards-compatible alias for dual-mode analogous OKLCH palette generation.
 */
export const generateGradientPalette = generateDualModeGradientPalette;

/** Mood family names, exported for skills, docs, and tests. */
export const PALETTE_MOOD_NAMES: readonly string[] = PALETTE_MOODS.map((mood) => mood.name);