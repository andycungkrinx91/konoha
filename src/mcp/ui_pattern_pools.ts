'use strict';

import { createSeededRandom } from './palette_seed';

export interface DesktopNavPatternSpec {
  id: string;
  label: string;
  structure: string;
}

export interface HeroLayoutPatternSpec {
  id: string;
  label: string;
  structure: string;
  usesCarousel: boolean;
}

export interface FontPairSpec {
  id: string;
  display_font: string;
  body_font: string;
  source: 'google' | 'fontshare';
}

export const DESKTOP_NAV_PATTERNS: readonly DesktopNavPatternSpec[] = [
  {
    id: 'floating-frosted-capsule',
    label: 'Floating Frosted Capsule Bar',
    structure: 'sticky centered glass capsule <nav>, brand left, 14-16px links, toggle & CTA right'
  },
  {
    id: 'split-command-pill',
    label: 'Split Brand + Command Popover Pill',
    structure: 'left brand pill + right command trigger opening bounded popover (max-w-md, <=420px, Tab/Esc)'
  },
  {
    id: 'compact-side-rail',
    label: 'Compact Frosted Side Rail',
    structure: 'slim 68-220px desktop rail <nav> (14-16px items, >=44px rows) + slim top utility strip'
  },
  {
    id: 'editorial-popover-bar',
    label: 'Minimal Header Bar + Bounded Popover Drawer',
    structure: '<=64px hairline frosted bar opening bounded category popover (max-w-2xl, 14-16px, Esc)'
  }
];

export const HERO_LAYOUT_PATTERNS: readonly HeroLayoutPatternSpec[] = [
  {
    id: 'asymmetric-editorial-split',
    label: 'Asymmetric 60/40 Editorial Split Stage',
    structure: 'full-width edge-to-edge photographic banner + asymmetric typography rail and floating glass card',
    usesCarousel: false
  },
  {
    id: 'spatial-stage-spotlight',
    label: 'Full-Bleed Frameless 3D Spatial Stage',
    structure: 'full-bleed viewport canvas combining photographic depth backdrop and frameless scroll-driven .glb stage',
    usesCarousel: false
  },
  {
    id: 'kinetic-type-curtain',
    label: 'Kinetic Display Typography Curtain',
    structure: 'full-width photographic ground + scroll-scrubbed oversized display scale and parallax foreground layers',
    usesCarousel: false
  },
  {
    id: 'bento-mosaic-showcase',
    label: 'Hero Bento Mosaic Spotlight',
    structure: 'full-width w-full hero section pairing wide primary photography with staggered live telemetry/feature tiles',
    usesCarousel: false
  },
  {
    id: 'cinematic-3d-carousel',
    label: 'Cinematic Multi-Slide 3D Hero Stage',
    structure: 'multi-slide Interactive Hero Banner Carousel with perspective: 1200px, >=4 slides, prev/next/dots/ArrowLeft/ArrowRight',
    usesCarousel: true
  }
];

export const CURATED_FONT_POOL: readonly FontPairSpec[] = [
  { id: 'syne-jakarta', display_font: 'Syne', body_font: 'Plus Jakarta Sans', source: 'google' },
  { id: 'cormorant-inter', display_font: 'Cormorant Garamond', body_font: 'Inter Variable', source: 'google' },
  { id: 'instrument-dm', display_font: 'Instrument Serif', body_font: 'DM Sans', source: 'google' },
  { id: 'clash-satoshi', display_font: 'Clash Display', body_font: 'Satoshi', source: 'fontshare' },
  { id: 'space-geist', display_font: 'Space Grotesk', body_font: 'Geist', source: 'google' },
  { id: 'fraunces-manrope', display_font: 'Fraunces', body_font: 'Manrope', source: 'google' },
  { id: 'playfair-work', display_font: 'Playfair Display', body_font: 'Work Sans', source: 'google' },
  { id: 'bodoni-figtree', display_font: 'Bodoni Moda', body_font: 'Figtree', source: 'google' },
  { id: 'boska-outfit', display_font: 'Boska', body_font: 'Outfit', source: 'fontshare' },
  { id: 'unbounded-karla', display_font: 'Unbounded', body_font: 'Karla', source: 'google' },
  { id: 'cabinet-switzer', display_font: 'Cabinet Grotesk', body_font: 'Switzer', source: 'fontshare' },
  { id: 'bricolage-onest', display_font: 'Bricolage Grotesque', body_font: 'Onest', source: 'google' },
  { id: 'newsreader-sora', display_font: 'Newsreader', body_font: 'Sora', source: 'google' },
  { id: 'young-vietnam', display_font: 'Young Serif', body_font: 'Be Vietnam Pro', source: 'google' },
  { id: 'gloock-archivo', display_font: 'Gloock', body_font: 'Archivo', source: 'google' },
  { id: 'erode-sentient', display_font: 'Erode', body_font: 'Sentient', source: 'fontshare' },
  { id: 'cinzel-lato', display_font: 'Cinzel', body_font: 'Lato', source: 'google' },
  { id: 'baskerville-public', display_font: 'Libre Baskerville', body_font: 'Public Sans', source: 'google' },
  { id: 'bebas-rubik', display_font: 'Bebas Neue', body_font: 'Rubik', source: 'google' },
  { id: 'oswald-source', display_font: 'Oswald', body_font: 'Source Sans 3', source: 'google' },
  { id: 'dmserif-jakarta', display_font: 'DM Serif Display', body_font: 'Plus Jakarta Sans', source: 'google' },
  { id: 'prata-albert', display_font: 'Prata', body_font: 'Albert Sans', source: 'google' }
];

/** Deterministically selects a compact desktop navigation pattern for a build seed. */
export function pickDesktopNavPattern(seed = 'konoha'): DesktopNavPatternSpec & { pool_size: number } {
  const random = createSeededRandom(`${seed}:desktop-nav`);
  const idx = Math.floor(random() * DESKTOP_NAV_PATTERNS.length);
  const picked = DESKTOP_NAV_PATTERNS[idx] || DESKTOP_NAV_PATTERNS[0];
  return { ...picked, pool_size: DESKTOP_NAV_PATTERNS.length };
}

/** Deterministically selects a creative hero layout pattern from seed and taste variance dial. */
export function pickHeroLayoutPattern(
  seed = 'konoha',
  designVariance = 8
): HeroLayoutPatternSpec & { pool_size: number } {
  const clampedVariance = Math.max(1, Math.min(10, Math.round(designVariance)));
  const random = createSeededRandom(`${seed}:hero-layout:v${clampedVariance}`);
  const idx = Math.floor(random() * HERO_LAYOUT_PATTERNS.length);
  const picked = HERO_LAYOUT_PATTERNS[idx] || HERO_LAYOUT_PATTERNS[0];
  return { ...picked, pool_size: HERO_LAYOUT_PATTERNS.length };
}

/** Deterministically selects a display + body font pairing from the curated 22-pair pool. */
export function pickRandomFontPair(seed = 'konoha'): FontPairSpec & { pool_size: number } {
  const random = createSeededRandom(`${seed}:fonts`);
  const idx = Math.floor(random() * CURATED_FONT_POOL.length);
  const picked = CURATED_FONT_POOL[idx] || CURATED_FONT_POOL[0];
  return { ...picked, pool_size: CURATED_FONT_POOL.length };
}

/** Returns a concise (~240 B) 3-mode light/dark/system theme implementation contract for a framework. */
export function buildThemeContract(frameworkDisplay: unknown): string {
  const fw = String(frameworkDisplay || '').toLowerCase();
  let hook = "0-FOUC <head> script; cycle light|dark|system on [data-theme-toggle]";
  if (fw.includes('next') || fw.includes('react')) {
    hook = "Next.js: 'use client'+mounted guard; 0-FOUC <head> script";
  } else if (fw.includes('svelte')) {
    hook = 'SvelteKit: $state+$effect runes; 0-FOUC app.html script';
  } else if (fw.includes('nuxt') || fw.includes('vue')) {
    hook = 'Nuxt: ref+onMounted; 0-FOUC useHead inline script';
  } else if (fw.includes('angular') || fw === 'ng') {
    hook = 'Angular: signal()+afterNextRender; 0-FOUC index.html script';
  }
  return `Modes: light|dark|system; control: [data-theme-toggle] -> [data-theme]; persist: localStorage('konoha-theme')+matchMedia('(prefers-color-scheme: dark)'); ${hook}`;
}
