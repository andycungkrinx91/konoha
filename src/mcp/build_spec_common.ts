'use strict';

import fs = require('fs');
import path = require('path');
import os = require('os');
import runtimeState = require('@konoha/kernel');
import skills = require('./skills');
import {
  createSeededRandom,
  generateDualModeGradientPalette,
  generateGradientPalette,
  PALETTE_MOOD_NAMES,
  type DualModeGradientPalette,
  type GradientPaletteMoodInfo,
  type PaletteModeTokens
} from './palette_seed';
import {
  DESKTOP_NAV_PATTERNS,
  HERO_LAYOUT_PATTERNS,
  CURATED_FONT_POOL,
  pickDesktopNavPattern,
  pickHeroLayoutPattern,
  pickRandomFontPair,
  buildThemeContract,
  type DesktopNavPatternSpec,
  type HeroLayoutPatternSpec,
  type FontPairSpec
} from './ui_pattern_pools';
import type KernelApi = require('@konoha/kernel');
type Database = KernelApi.SqliteDatabase;

export interface FrameworkSpec {
  canonical: string;
  display: string;
  identifiers: Set<string>;
  scaffold_command: string;
  routing: string;
  validation: string[];
  required_scripts: string[];
  source_extensions: Set<string>;
  skill_prefix: string;
}

export interface TasteDials {
  design_variance: number;
  motion_intensity: number;
  visual_density: number;
}

export interface SkillPreviewBlock {
  skill_name: string;
  content: string;
  byte_size: number;
  token_efficient: boolean;
}

export interface DomainVector {
  id: string;
  keywords: string[];
}

export interface DesignBrief {
  status: string;
  project: { name: string; description: string };
  fields: readonly string[];
  instructions: string;
  inferred_domain_hints: string[];
}

const BUILD_FRAMEWORKS: Record<'next' | 'svelte' | 'nuxt' | 'angular', FrameworkSpec> = {
  next: {
    canonical: 'nextjs',
    display: 'Next.js 16.3',
    identifiers: new Set(['next', 'nextjs', 'react']),
    scaffold_command: 'rtk pnpm create next-app@latest <project-name> --typescript --tailwind --eslint --app --src-dir --no-turbopack --import-alias "@/*" --use-pnpm --silent',
    routing: 'Use Next.js 16 App Router under app/ (strictly Next.js 16.3+, React 19, fully custom-themed Tailwind v4 — NEVER Next.js 15, 14, or hash-based SPA routing).',
    validation: ['pnpm run lint', 'pnpm run build'],
    required_scripts: ['pnpm lint', 'pnpm build', 'pnpm start', 'pnpm dev'],
    source_extensions: new Set(['.html', '.css', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx']),
    skill_prefix: 'nextjs'
  },
  svelte: {
    canonical: 'sveltekit',
    display: 'SvelteKit',
    identifiers: new Set(['svelte', 'sveltekit']),
    scaffold_command: 'rtk pnpm dlx sv create <project-name> --template minimal --types ts --no-add-ons --install pnpm',
    routing: 'Use SvelteKit 2 + Svelte 5 file-based routing under src/routes/ — NEVER hash-based SPA routing.',
    validation: ['pnpm run check', 'pnpm run lint', 'pnpm run build'],
    required_scripts: ['pnpm check', 'pnpm lint', 'pnpm build', 'pnpm start', 'pnpm dev'],
    source_extensions: new Set(['.html', '.css', '.js', '.mjs', '.ts', '.svelte']),
    skill_prefix: 'svelte'
  },
  nuxt: {
    canonical: 'nuxt',
    display: 'Nuxt 4.3',
    identifiers: new Set(['nuxt', 'nuxt3', 'vue']),
    scaffold_command: 'rtk pnpm dlx nuxi@latest init <project-name> --packageManager pnpm --gitInit false',
    routing: 'Use Nuxt 4.3 file-based routing under app/pages/ and app/layouts/ — NEVER hash-based SPA routing.',
    validation: ['pnpm run lint', 'pnpm run build'],
    required_scripts: ['pnpm lint', 'pnpm build', 'pnpm start', 'pnpm dev'],
    source_extensions: new Set(['.html', '.css', '.js', '.mjs', '.ts', '.vue']),
    skill_prefix: 'nuxt'
  },
  angular: {
    canonical: 'angular',
    display: 'Angular 20+ Signals',
    identifiers: new Set(['angular', 'ng']),
    scaffold_command: 'rtk pnpm dlx @angular/cli@latest new <project-name> --package-manager=pnpm --style=scss --routing=true --ssr=false --skip-tests=true --skip-git=true',
    routing: 'Use Angular 20+ Signals with standalone components and app.routes.ts — NEVER hash-based SPA routing.',
    validation: ['pnpm run lint', 'pnpm run build'],
    required_scripts: ['pnpm lint', 'pnpm build', 'pnpm start', 'pnpm dev'],
    source_extensions: new Set(['.html', '.css', '.scss', '.js', '.mjs', '.ts']),
    skill_prefix: 'angular'
  }
};

function humanBuiltFingerprintDirectives(mode = 'build_from_text'): string[] {
  const iconRule = mode === 'build_from_source'
    ? 'Phosphor/inline SVG icons (ban lucide-react/svelte/vue-next/angular)'
    : 'Phosphor (@phosphor-icons/*) or inline SVG (ban lucide-react/svelte/vue-next/angular)';
  return [
    `Brand: <meta name="generator" content="Build by konoha">+footer Build by konoha;0 AI comments;favicon/OG;${iconRule}.`
  ];
}

const FRAMEWORK_STYLING_FINGERPRINT_DIRECTIVES: Record<'next' | 'svelte' | 'nuxt' | 'angular', string[]> = {
  next: [
    'Next.js Styling: customize Tailwind theme scale (spacing,colors,radii,fonts); no stock defaults.',
    'Next.js Primitives: bespoke components/primitives (no shadcn components/ui).'
  ],
  svelte: [
    'SvelteKit Styling: scoped <style> + one global custom-properties stylesheet; never tailwindcss, shadcn-svelte, or Skeleton.',
    'SvelteKit Layout: express navigation/header/sidebar dimensions in scoped CSS with design tokens.'
  ],
  nuxt: [
    'Nuxt Styling: no @nuxtjs/tailwindcss defaults or Nuxt UI/Pro; custom Tailwind tokens or hand-written CSS/SCSS.',
    'Nuxt Config: minimal nuxt.config; hand-write components without auto-imported UI stacks.'
  ],
  angular: [
    'Angular Styling: hand-written global + component-scoped SCSS without Tailwind on Angular CLI.'
  ]
};

export interface CardMotionSpec {
  framework: 'nextjs' | 'sveltekit' | 'nuxt' | 'angular';
  library: string;
  card_types: readonly ['product', 'feature', 'bento', 'metric', 'content'];
  directive: string;
}

const CARD_MOTION_TYPES = ['product', 'feature', 'bento', 'metric', 'content'] as const;

const FRAMEWORK_CARD_MOTION_SPECS: Record<'next' | 'svelte' | 'nuxt' | 'angular', CardMotionSpec> = {
  next: {
    framework: 'nextjs',
    library: 'Framer Motion (motion/react)',
    card_types: CARD_MOTION_TYPES,
    directive: 'Framer Motion / motion/react (layout, AnimatePresence, useScroll, whileHover/whileInView spring + useReducedMotion)'
  },
  svelte: {
    framework: 'sveltekit',
    library: 'svelte/motion + motion',
    card_types: CARD_MOTION_TYPES,
    directive: 'svelte/motion (Spring/Tween) + motion (animate/stagger/inView/scroll) + transition + prefers-reduced-motion'
  },
  nuxt: {
    framework: 'nuxt',
    library: 'motion-v + motion',
    card_types: CARD_MOTION_TYPES,
    directive: 'motion-v (<Motion>, AnimatePresence, useSpring/useScroll) + motion (spring/inView + prefers-reduced-motion)'
  },
  angular: {
    framework: 'angular',
    library: 'motion JS API + Signals',
    card_types: CARD_MOTION_TYPES,
    directive: 'motion (animate/spring/stagger/inView/scroll) + animate.enter + prefers-reduced-motion'
  }
};

function resolveFrameworkKey(displayFramework: unknown): 'next' | 'svelte' | 'nuxt' | 'angular' | null {
  const fw = String(displayFramework || '').toLowerCase();
  if (fw.includes('next') || fw.includes('react')) return 'next';
  if (fw.includes('svelte')) return 'svelte';
  if (fw.includes('nuxt') || fw.includes('vue')) return 'nuxt';
  if (fw.includes('angular') || fw === 'ng') return 'angular';
  return null;
}

function frameworkStylingDirectives(displayFramework: unknown): string[] {
  const key = resolveFrameworkKey(displayFramework);
  return key ? FRAMEWORK_STYLING_FINGERPRINT_DIRECTIVES[key] : [];
}

function pickCardMotionSpec(displayFramework: unknown): CardMotionSpec | null {
  const key = resolveFrameworkKey(displayFramework);
  return key ? FRAMEWORK_CARD_MOTION_SPECS[key] : null;
}

const UNIFIED_MODERN_UI_TOKENS = Object.freeze({
  reference_style_default: 'Aurem + Gluck Editorial Glassmorphic Dark-First Reference',
  container_max_width: '1300px',
  section_padding_y: '160px-200px',
  bento_grid: '3-col (333x303 base cell, 665x635 2x2 featured tile)',
  display_scale: '120px / 90px / 60px (line-height 1.04-1.08, tracking -4px to -6px)',
  body_scale: '16px / 26px',
  base_ink: '#0c0a0a',
  base_bone: '#f4efec',
  glass_blur_light: '20px',
  glass_blur_dark: '24px',
  glass_surface: 'backdrop-filter: blur(var(--glass-blur, 20px)) saturate(180%)',
  glass_background_dark: 'rgba(18, 15, 14, 0.76)',
  glass_background_light: 'rgba(244, 239, 236, 0.78)',
  glass_border: '1px solid rgba(244, 239, 236, 0.18)',
  glass_specular_highlight: 'inset 0 1px 0 rgba(244, 239, 236, 0.22), 0 16px 40px rgba(18, 15, 14, 0.24)',
  glass_contrast_min: '4.5:1',
  glass_card_uniformity: 'single blur 20px/24px(--glass-blur),token --glass-bg,1px border,inset 0 1px 0,@supports,>=4.5:1;NO glass-on-glass stacking/glow',
  scrolled_header_contrast: '>=4.5:1 in light, dark, system (--header-scrolled-bg/--header-scrolled-fg)',
  nav_menu_policy: 'seeded>=3 desktop nav(14-16px);mobile dock(md:hidden,>=768px);ban hamburger/drawer',
  desktop_nav_patterns: DESKTOP_NAV_PATTERNS.map((p) => p.id),
  hero_layout_policy: 'w-full <img> hero;frameless transparent 3D(no box/border/opaque panel)',
  purple_ban_policy: 'block 234-355deg hues, neon cyan (>0.14 C), electric lime, #3B82F6/blue-*, orange->pink/teal->purple/cyan->magenta',
  runtime_hygiene_policy: 'Three.js/WebGL allowed;ban THREE.Clock/PCFSoftShadowMap(THREE.Timer+PCFShadowMap),data-scroll-behavior="smooth",touch-action: none;0 warn',
  gradient_system: '4-stop analogous OKLCH palette (same hue family <=45deg, C<=0.13 light / <=0.10 dark, monotonic L gap>=0.12) across ambient/mesh/hero/accent',
  scroll_reveal: 'IntersectionObserver + prefers-reduced-motion',
  carousel_role: 'aria-roledescription="carousel"',
  hero_min_slides: 4,
  hero_slide_interval_ms: 3400,
  motion_timing_ms: '200 / 400 / 600 / 1000 (expo-out / spring)',
  hover_scale: 1.07,
  route_transition: '1000ms cubic-bezier(.63,0,.22,1)',
  theme_modes: ['light', 'dark', 'system'] as const,
  theme_default: 'dark',
  theme_persistence: 'localStorage + prefers-color-scheme (0 FOUC inline init)',
  icon_library: '@phosphor-icons/* (current @lucide/* 1.87.0 optional; banned: lucide-vue-next, lucide-svelte, lucide-angular)',
  independent_package_json: true,
  primary_glb_path: null as string | null,
  glb_3d_contract: {
    required_count: 1,
    format: 'glb',
    scroll_driven: true,
    lazy_loaded: true,
    static_poster_fallback: true
  },
  error_pages_policy: 'distinct dynamic artistic 4xx/5xx composition per status class',
  chunin_pkg_check_required: true,
  verified_npm_baseline: {
    next: '16.5.0',
    nuxt: '4.7.1',
    svelte: '5.60.2',
    '@sveltejs/kit': '3.5.0',
    '@angular/core': '22.3.2',
    three: '0.187.0',
    motion: '15.0.1',
    gsap: '3.15.1',
    tailwindcss: '4.3.5'
  },
  yamanaka_3d_handoff_required: true,
  collaboration_contract: {
    required_agents: ['jonin', 'chunin', 'yamanaka'] as const,
    jonin_role: 'Brief, style board, 4-framework UI/motion/3D, zero-slop gate',
    chunin_role: 'Verify npm versions and live refs via Playwright REA',
    yamanaka_role: '1 scroll-driven .glb + poster fallback (primary_glb_path)'
  }
});

/**
 * Full palette block for a seed: four OKLCH harmony stops plus light, dark, and
 * system prefers-color-scheme CSS tokens. Deterministic per seed; unique across seeds.
 */
function generateRandomGradientPalette(seed = 'konoha'): {
  colors: [string, string, string, string];
  light: PaletteModeTokens;
  dark: PaletteModeTokens;
  baseHue: number;
  mood: GradientPaletteMoodInfo;
  css_gradient: string;
  css_mesh_gradient: string;
  css_variables: Record<string, string>;
  css_tokens_block: string;
} {
  const dual: DualModeGradientPalette = generateDualModeGradientPalette(seed);
  const { light, dark, mood, baseHue } = dual;
  const lc = light.colors;
  const dc = dark.colors;
  const cssGradient = `linear-gradient(135deg,${lc[0]},${lc[1]} 34%,${lc[2]} 68%,${lc[3]})`;
  const cssMeshGradient = `radial-gradient(at 14% 18%,${lc[0]}38,transparent 48%),radial-gradient(at 86% 16%,${lc[1]}34,transparent 46%),radial-gradient(at 78% 82%,${lc[2]}30,transparent 52%),radial-gradient(at 18% 84%,${lc[3]}34,transparent 50%)`;
  const cssVariables: Record<string, string> = {
    '--g1': lc[0],
    '--g2': lc[1],
    '--g3': lc[2],
    '--g4': lc[3],
    '--grad-1': 'var(--g1)',
    '--grad-2': 'var(--g2)',
    '--grad-3': 'var(--g3)',
    '--grad-4': 'var(--g4)',
    '--grad-ambient': cssGradient,
    '--grad-mesh': cssMeshGradient
  };
  const darkOverrides = `--g1:${dc[0]};--g2:${dc[1]};--g3:${dc[2]};--g4:${dc[3]};--bg:${dark.bg};--text:${dark.text};--glass-bg:${dark.glassBg};--glass-blur:${dark.glassBlur};--header-scrolled-bg:${dark.bg}eb`;
  const lightBlock = `:root,[data-theme="light"]{--g1:${lc[0]};--g2:${lc[1]};--g3:${lc[2]};--g4:${lc[3]};--bg:${light.bg};--text:${light.text};--glass-bg:${light.glassBg};--glass-border:color-mix(in srgb,var(--text) 16%,transparent);--glass-blur:${light.glassBlur};--glass-highlight:color-mix(in srgb,var(--bg) 72%,var(--text) 12%);--grad-1:var(--g1);--grad-2:var(--g2);--grad-3:var(--g3);--grad-4:var(--g4);--grad-ambient:linear-gradient(135deg,var(--g1),var(--g2),var(--g3),var(--g4));--grad-mesh:${cssMeshGradient};--bg-canvas:var(--bg);--text-primary:var(--text);--bg-glass:var(--glass-bg);--border-hairline:var(--glass-border);--glass-specular:inset 0 1px 0 var(--glass-highlight);--header-scrolled-bg:${light.bg}eb;--header-scrolled-fg:var(--text)}`;
  const cssTokensBlock = [
    lightBlock,
    `[data-theme="dark"]{${darkOverrides}}`,
    `@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){${darkOverrides}}}`
  ].join('\n');
  return {
    colors: lc,
    light,
    dark,
    baseHue,
    mood,
    css_gradient: cssGradient,
    css_mesh_gradient: cssMeshGradient,
    css_variables: cssVariables,
    css_tokens_block: cssTokensBlock
  };
}

function buildReferenceDesignTokens(seed = 'konoha', framework: unknown = null, designVariance = 8) {
  const {
    collaboration_contract: _cc,
    reference_style_default: _rsd,
    error_pages_policy: _epp,
    chunin_pkg_check_required: _cpcr,
    yamanaka_3d_handoff_required: _y3hr,
    icon_library: _il,
    theme_persistence: _tp,
    scroll_reveal: _sr,
    bento_grid: _bg,
    display_scale: _ds,
    body_scale: _bs,
    base_ink: _bi,
    base_bone: _bb,
    glass_blur_light: _gbl,
    glass_blur_dark: _gbd,
    glass_contrast_min: _gcm,
    purple_ban_policy: _pbp,
    gradient_system: _gs,
    motion_timing_ms: _mtm,
    route_transition: _rt,
    theme_default: _td,
    independent_package_json: _ipj,
    desktop_nav_patterns: _dnp,
    section_padding_y: _spy,
    ...coreTokens
  } = UNIFIED_MODERN_UI_TOKENS;
  const cardMotion = pickCardMotionSpec(framework);
  const { structure: _heroStruct, ...heroLayoutCompact } = pickHeroLayoutPattern(seed, designVariance);
  const { structure: _navStruct, ...navCompact } = pickDesktopNavPattern(seed);
  const { light: _l, dark: _d, baseHue: _bh, ...rawPalette } = generateRandomGradientPalette(seed);
  const { '--grad-ambient': _ga, '--grad-mesh': _gm, ...compactCssVars } = rawPalette.css_variables;
  const compactPalette = { ...rawPalette, css_variables: compactCssVars };
  return {
    ...coreTokens,
    gradient_palette: compactPalette,
    font_pair: pickRandomFontPair(seed),
    desktop_nav_pattern: navCompact,
    hero_layout_pattern: heroLayoutCompact,
    ...(cardMotion ? { card_motion: cardMotion } : {})
  };
}

function unifiedModernUiUxDirectives(
  displayFramework: unknown,
  mode: 'build_from_text' | 'build_from_source' = 'build_from_text',
  seed = 'konoha',
  designVariance = 8
): string[] {
  const fw = String(displayFramework || '').trim() || 'Target Framework';
  const isSource = mode === 'build_from_source';
  const desktopNav = pickDesktopNavPattern(seed);
  const heroLayout = pickHeroLayoutPattern(seed, designVariance);
  const cardMotion = pickCardMotionSpec(displayFramework);
  const prefix = resolveFrameworkSkillPrefix(fw) || 'target';
  const cardMotionDirective = cardMotion
    ? `Card Motion (${fw}): cards (${cardMotion.card_types.join(',')})+banners + carousels + scroll + menus->${cardMotion.directive}.`
    : `Card Motion (${fw}): cards (product,feature,bento,metric,content)+banners + carousels + scroll + menus->spring+prefers-reduced-motion.`;
  return [
    `Creative(${fw}):max creativity,brief-driven UI;jonin-skill/reference-style-design(1300px,333x303/665x635,#0c0a0a,#f4efec).`,
    `4-Gradient Color System(${fw}):harmonious 4-stop / 4-color analogous OKLCH gradient(--g1..--g4/--grad-1..--grad-4,--grad-ambient,--grad-mesh;<=45deg,C<=0.13/0.10,L gap>=0.12,tinted --bg) via var(--grad-*) across ambient canvas, mesh, hero, and accent surfaces(ban 234-355deg,cyan C>0.14,lime,#3B82F6/blue-*,orange->pink/teal->purple/cyan->magenta,background-blend-mode: screen).`,
    `Full Glassmorphism(${fw}):single system-wide blur (20px light / 24px dark via --glass-blur,backdrop-filter: blur(var(--glass-blur)) saturate(180%)),token-tinted --glass-bg,consistent 1px luminous hairline borders,specular highlight inset 0 1px 0,@supports not (backdrop-filter: blur(1px)) fallback,>=4.5:1;NO glass-on-glass stacking/glow(ban plain white/opaque cards,bg-[var(--bg-surface)],ad-hoc corner tints,picsum.photos).`,
    `Never CSS-Only(${fw}):CSS glass/tokens only;JS Motion/Three.js/WebGL(three,@react-three/fiber,@tresjs/core,@threlte/core,angular-three,WebGLRenderer,<canvas> explicitly ALLOWED)/Canvas/SVG/WAAPI(element.animate)/RAF/gsap+IntersectionObserver;lifecycle cleanup&token-driven JS colors;scale(1.07),touch-action: none on @use-gesture/drag targets.`,
    cardMotionDirective,
    `Hero [${heroLayout.id}](${fw}):full-width edge-to-edge w-full(no max-width/inset/boxed/rounded card wrapper),<img> or frameless transparent 3D(no box, border, opaque canvas bg, or white panel);${heroLayout.id} or Interactive Hero Banner Carousel(${isSource ? 'source >=4 slides,' : ''}>=4 slides,aria-roledescription="carousel",perspective: 1200px,ArrowLeft/ArrowRight,3400ms,Motion,reduced-motion).`,
    `Nav(${fw}):[${desktopNav.id}] compact frosted-glass navigation bar or compact popover/command pill(14px-16px nav items,>=44px,Motion pill);ban oversized full-screen display-font menu overlays;zero duplicate nav DOM;mobile-only docking bottom navigation(data-bottom-dock,md:hidden,display:none >=768px,never desktop-visible,position: fixed,pb-20,safe-area,>=44px);ban hamburger toggle,mobile drawer,slide-out menu.`,
    `Themes(${fw}):data-theme-toggle light, dark, and system(localStorage+matchMedia 0-FOUC),20+ font pool,scrolled sticky header token pair(--header-scrolled-bg/--header-scrolled-fg >=4.5:1 light, dark, system;never inherit unchecked),1000ms cubic-bezier(.63,0,.22,1),4xx/5xx.`,
    `Skills(${prefix}):ONLY required_skills via get_skill(never antislop*);@jonin/@chunin/@yamanaka(1 .glb+poster primary_glb_path,independent package.json);Three.js allowed—ban ONLY THREE.Clock & PCFSoftShadowMap(THREE.Timer or RAF delta+PCFShadowMap),<html data-scroll-behavior="smooth">(Next.js),zero console errors, browser/build warnings, deprecations, CVEs.`
  ];
}

function matchFrameworkSpec(framework: unknown): FrameworkSpec | null {
  const fwClean = String(framework || '').toLowerCase().replace(/[.\s-]/g, '');
  for (const value of Object.values(BUILD_FRAMEWORKS)) {
    for (const identifier of value.identifiers) {
      if (fwClean === identifier.replace(/[.\s-]/g, '')) return value;
    }
  }
  return null;
}

function validateDialValue(val: unknown, key: keyof TasteDials): asserts val is number {
  if (typeof val !== 'number' || isNaN(val) || val < 1 || val > 10) {
    throw new Error(`${key} must be a number from 1 to 10`);
  }
}

function parseTasteDials(tasteDials: unknown): TasteDials {
  const dials: TasteDials = { design_variance: 8, motion_intensity: 7, visual_density: 6 };
  if (!tasteDials) return dials;
  if (typeof tasteDials !== 'object' || Array.isArray(tasteDials)) {
    throw new Error('taste_dials must be an object');
  }
  const dialInput = tasteDials as Record<string, unknown>;
  for (const key of Object.keys(dials) as Array<keyof TasteDials>) {
    if (!(key in dialInput)) continue;
    const val = dialInput[key];
    validateDialValue(val, key);
    dials[key] = val;
  }
  return dials;
}

function validateBuildInput(
  name: unknown,
  description: unknown = null,
  framework: unknown = null,
  tasteDials: unknown = null
): { frameworkSpec: FrameworkSpec; tasteDials: TasteDials } {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name.trim())) {
    throw new Error('name must contain 1-100 letters, numbers, dots, underscores, or hyphens');
  }
  if (description !== null && (typeof description !== 'string' || !description.trim())) {
    throw new Error('description is required');
  }
  const spec = matchFrameworkSpec(framework);
  if (!spec) {
    throw new Error('framework must be one of: nextjs, nuxt, sveltekit, angular');
  }
  return { frameworkSpec: spec, tasteDials: parseTasteDials(tasteDials) };
}

function resolveBuildSourceDir(sourceDir: unknown): string {
  if (!sourceDir || typeof sourceDir !== 'string' || !sourceDir.trim()) {
    throw new Error('source_dir is required');
  }
  let raw = sourceDir.trim();
  if (raw.startsWith('~/') || raw === '~') {
    raw = path.join(os.homedir(), raw.substring(1));
  }
  const workspace = path.resolve(runtimeState.getWorkspaceRoot() || process.cwd());
  const resolved = path.resolve(path.isAbsolute(raw) ? raw : path.join(workspace, raw));
  let realResolved = resolved;
  let realWorkspace = workspace;
  try { realResolved = fs.realpathSync(resolved); } catch (_) { /* intentional fallback */ }
  try { realWorkspace = fs.realpathSync(workspace); } catch (_) { /* intentional fallback */ }

  // `~/.konoha` can itself sit behind a symlink (macOS resolves `/var` to
  // `/private/var`), while `realResolved` is already canonical — so the allowed
  // root has to be canonicalised too or every scratch dir under it is rejected.
  let realKonohaDir = path.resolve(runtimeState.KONOHA_DIR);
  try { realKonohaDir = fs.realpathSync(realKonohaDir); } catch (_) { /* intentional fallback */ }

  const isWin = process.platform === 'win32';
  const norm = (p: string): string => (isWin ? p.toLowerCase() : p);
  const allowedRoots = [norm(realWorkspace), norm(realKonohaDir)];
  const isAllowed = allowedRoots.some((root) => {
    const r = norm(realResolved);
    return r === root || r.startsWith(root + path.sep);
  });
  if (!isAllowed) {
    throw new Error(`Source directory outside workspace: ${sourceDir}`);
  }
  let effectiveResolved = resolved;
  if (
    !fs.existsSync(effectiveResolved)
    && String(sourceDir).trim() === 'src'
    && norm(realWorkspace) === norm(realKonohaDir)
    && fs.existsSync(path.join(workspace, 'dist', 'src'))
  ) {
    effectiveResolved = path.join(workspace, 'dist', 'src');
  }
  if (!fs.existsSync(effectiveResolved) || !fs.statSync(effectiveResolved).isDirectory()) {
    throw new Error(`Source directory not found: ${sourceDir}`);
  }
  return effectiveResolved;
}

function resolveFrameworkSkillPrefix(displayFramework: unknown): string | null {
  const key = resolveFrameworkKey(displayFramework);
  return key ? BUILD_FRAMEWORKS[key].skill_prefix : null;
}

function resolveScopedJoninSkills(
  displayFramework: unknown,
  mode: 'build_from_text' | 'build_from_source',
  description = ''
): { required: string[]; embedded: string[] } {
  const prefix = resolveFrameworkSkillPrefix(displayFramework);
  const fwUi = prefix ? `jonin-skill/${prefix}-ui-expert` : null;
  const fwCode = prefix ? `jonin-skill/${prefix}-code-expert` : null;
  const fwMotion = prefix ? `jonin-skill/motion-${prefix}` : null;
  if (mode === 'build_from_source') {
    const required = [
      fwUi,
      fwCode,
      fwMotion,
      'jonin-skill/reference-style-design',
      'jonin-skill/taste-skill-frontend-expert',
      'jonin-skill/source-fidelity-directives'
    ].filter((s): s is string => Boolean(s));
    const embedded = [fwUi, fwMotion, 'jonin-skill/reference-style-design'].filter((s): s is string => Boolean(s));
    return { required, embedded };
  }
  const lowerDesc = String(description || '').toLowerCase();
  const hasMotionFocus = /\b(?:framer|motion|kinetic|storytelling|scroll|stagger|spring|animation)\b/.test(lowerDesc);
  const hasSvgFocus = /\b(?:svg|kinetic|storytelling|morph|vector|path)\b/.test(lowerDesc);
  const has3dFocus = /\b(?:3d|glb|gltf|webgl|three\.?js|threlte|spatial|r3f|spline)\b/.test(lowerDesc);
  const hasShaderFocus = /\b(?:shader|glsl|fragment|vertex)\b/.test(lowerDesc);
  const required = [
    fwUi,
    fwMotion,
    'jonin-skill/reference-style-design',
    'jonin-skill/taste-skill-frontend-expert',
    hasMotionFocus ? 'jonin-skill/framer-motion-animator' : null,
    hasSvgFocus ? 'jonin-skill/svg-animation-motion-expert' : null,
    has3dFocus ? 'jonin-skill/web-3d-graphics-expert' : null,
    has3dFocus || hasShaderFocus ? 'jonin-skill/glsl-shader-expert' : null
  ].filter((s): s is string => Boolean(s));
  const embedded = [fwUi, fwMotion, 'jonin-skill/reference-style-design'].filter((s): s is string => Boolean(s));
  return { required, embedded };
}

function resolveFrameworkRoutingRefs(displayFramework: unknown): string[] {
  const prefix = resolveFrameworkSkillPrefix(displayFramework);
  return prefix ? [`jonin-skill/${prefix}-ui-expert`, `jonin-skill/${prefix}-code-expert`, `jonin-skill/motion-${prefix}`] : [];
}

function normalizeFrameworkName(framework: unknown): string {
  const { frameworkSpec } = validateBuildInput('build', null, framework);
  return frameworkSpec.display;
}

function fetchSkillPreview(conn: Database, name: string): SkillPreviewBlock | null {
  const resolved = skills.fuzzyResolveSkill(name, conn) || name;
  try {
    const row = conn.prepare('SELECT content FROM skills WHERE name = ?').get(resolved) as { content?: string } | undefined;
    if (!row || !row.content) return null;
    const raw = row.content.trim();
    const bodyOnly = raw.replace(/^---[\s\S]*?---\s*/, '').trim() || raw;
    const maxPreviewChars = 200;
    let preview = bodyOnly.substring(0, maxPreviewChars).trim();
    if (bodyOnly.length > maxPreviewChars) {
      preview += `\n...(konoha.get_skill('${resolved}'))`;
    }
    return { skill_name: resolved, content: preview, byte_size: Buffer.byteLength(raw, 'utf8'), token_efficient: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(`[mcp konoha] Error loading skill ${resolved}: ${msg}\n`);
    return null;
  }
}

function loadSkillContentForBuild(skillNames: readonly string[], conn: Database): SkillPreviewBlock[] {
  const blocks: SkillPreviewBlock[] = [];
  for (const name of skillNames) {
    const item = fetchSkillPreview(conn, name);
    if (item) blocks.push(item);
  }
  return blocks;
}

const DESIGN_BRIEF_FIELDS: readonly string[] = [
  'product',
  'industry',
  'audience',
  'primary_objective',
  'user_outcome',
  'information_architecture',
  'interactions',
  'visual_identity',
  'technical_constraints'
];

const DOMAIN_VECTORS: readonly DomainVector[] = [
  { id: 'security_audit', keywords: ['security', 'cve', 'owasp', 'pentest', 'penetration test', 'vulnerability', 'nikto', 'nmap', 'xss', 'sqli', 'ssrf', 'idor', 'hardening', 'threat model'] },
  { id: 'corporate_business', keywords: ['corporate', 'business site', 'production website', 'consultancy', 'firm', 'company website'] },
  { id: 'saas_production', keywords: ['saas', 'platform', 'subscription', 'pricing', 'waitlist', 'product launch'] },
  { id: 'ai_developer_tools', keywords: ['ai', 'llm', 'model', 'developer tool', 'sdk', 'api', 'agent'] },
  { id: 'admin_operations', keywords: ['admin', 'dashboard', 'operations', 'back office', 'internal tool', 'monitoring', 'telemetry', 'crm', 'infra', 'infrastructure'] },
  { id: 'creative_agency_studio', keywords: ['agency', 'studio', 'creative', 'branding'] },
  { id: 'personal_portfolio', keywords: ['portfolio', 'resume', 'curriculum vitae', 'personal site'] },
  { id: 'architecture_interior', keywords: ['architecture', 'interior', 'architect', 'spatial design'] },
  { id: 'education_research', keywords: ['course', 'school', 'university', 'research', 'learning', 'curriculum'] },
  { id: 'media_journalism', keywords: ['news', 'magazine', 'journalism', 'editorial', 'publication', 'blog'] },
  { id: 'healthcare_wellness', keywords: ['health', 'clinic', 'wellness', 'medical', 'patient', 'therapy'] },
  { id: 'finance_fintech', keywords: ['fintech', 'bank', 'payment', 'trading', 'invoice', 'wallet', 'loan'] },
  { id: 'community_social', keywords: ['community', 'forum', 'social', 'members', 'network'] },
  { id: 'events_entertainment', keywords: ['event', 'conference', 'festival', 'ticket', 'entertainment', 'concert'] },
  { id: 'nonprofit_public', keywords: ['nonprofit', 'charity', 'donation', 'public service', 'ngo', 'volunteer'] },
  { id: 'documentation_knowledge', keywords: ['documentation', 'docs', 'knowledge base', 'developer portal', 'api reference', 'handbook', 'wiki'] },
  { id: 'ecommerce_marketplace', keywords: ['e-commerce', 'ecommerce', 'store', 'shop', 'catalog', 'checkout', 'storefront', 'marketplace', 'cart'] }
];

function inferDomainHints(description: string): string[] {
  const text = (description || '').toLowerCase();
  return DOMAIN_VECTORS
    .filter((v) => v.keywords.some((k) => text.includes(k)))
    .map((v) => v.id);
}

function buildDesignBrief(name: string, description: string): DesignBrief {
  return {
    status: 'requires_jonin_authoring',
    project: { name, description },
    fields: DESIGN_BRIEF_FIELDS,
    instructions: 'Author all 9 fields from description/domain before layout, palette, or motion; mark inferred values "[inferred]".',
    inferred_domain_hints: inferDomainHints(description)
  };
}

function frameworkSourceSignals(filename: string, content: string): string[] {
  const lowerName = filename.toLowerCase();
  const lowerContent = content.toLowerCase();
  const signals = new Set<string>();
  if (lowerName.endsWith('.tsx') || lowerName.endsWith('.jsx') || lowerContent.includes('next/') || lowerContent.includes('next.js')) {
    signals.add('nextjs');
  }
  if (lowerName.endsWith('.svelte') || lowerContent.includes('svelte') || lowerContent.includes("from '$app/")) {
    signals.add('sveltekit');
  }
  if (lowerName.endsWith('.vue') || lowerContent.includes('definepagemeta') || lowerContent.includes('<script setup')) {
    signals.add('nuxt');
  }
  if (lowerName.endsWith('.component.ts') || lowerContent.includes('@component') || lowerContent.includes('standalone: true') || lowerContent.includes('signal(')) {
    signals.add('angular');
  }
  return Array.from(signals).sort();
}

export type {
  DesktopNavPatternSpec,
  HeroLayoutPatternSpec,
  FontPairSpec,
  DualModeGradientPalette,
  PaletteModeTokens
};

export {
  BUILD_FRAMEWORKS,
  CURATED_FONT_POOL,
  DESKTOP_NAV_PATTERNS,
  HERO_LAYOUT_PATTERNS,
  CARD_MOTION_TYPES,
  FRAMEWORK_CARD_MOTION_SPECS,
  humanBuiltFingerprintDirectives,
  FRAMEWORK_STYLING_FINGERPRINT_DIRECTIVES,
  frameworkStylingDirectives,
  UNIFIED_MODERN_UI_TOKENS,
  createSeededRandom,
  generateDualModeGradientPalette,
  generateGradientPalette,
  PALETTE_MOOD_NAMES,
  generateRandomGradientPalette,
  pickRandomFontPair,
  pickDesktopNavPattern,
  pickHeroLayoutPattern,
  buildThemeContract,
  pickCardMotionSpec,
  buildReferenceDesignTokens,
  unifiedModernUiUxDirectives,
  validateBuildInput,
  resolveBuildSourceDir,
  normalizeFrameworkName,
  resolveFrameworkSkillPrefix,
  resolveScopedJoninSkills,
  resolveFrameworkRoutingRefs,
  loadSkillContentForBuild,
  DESIGN_BRIEF_FIELDS,
  DOMAIN_VECTORS,
  inferDomainHints,
  buildDesignBrief,
  frameworkSourceSignals
};
