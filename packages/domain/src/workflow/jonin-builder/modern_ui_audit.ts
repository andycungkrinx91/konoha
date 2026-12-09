import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  detectProjectUiSurface,
  SURFACE_BLOCKING_GATES,
  type ProjectUiAuditOptions,
  type UiSurfaceKind
} from './ui_surface.js';
import {
  buildUiRejectionDetails,
  computeInlineUiContentHash,
  computeProjectUiContentHash,
  getCachedModernAudit,
  getCachedProjectAudit,
  hashUiFileContent,
  inspectRuntimeHygiene,
  setCachedModernAudit,
  setCachedProjectAudit,
  type CollectedUiFile,
  type UiGateFailureDetail
} from './ui_audit_cache.js';

import {
  inspectFullMotionChoreography,
  inspectFullWidthHeroBanner,
  inspectNoPurpleColors
} from './ui_design_guards.js';

/**
 * Modern UI/UX audit gate helpers for Jonin Live Browser Monitor.
 * Enforces non-purple palettes, full Framer Motion choreography, full-width hero images,
 * full glassmorphism, compact frosted navigation, theme toggle, and bottom dock.
 */

export interface ModernUiAuditResult {
  passed: boolean;
  score: string;
  placeholder_images_detected: boolean;
  hero_layout_mode?: 'carousel' | 'creative-hero' | 'none';
  supports_system_theme?: boolean;
  checks: {
    no_purple_palette: boolean;
    no_placeholder_images: boolean;
    four_gradient_color_system: boolean;
    glassmorphism_surface: boolean;
    motion_or_scroll_effects: boolean;
    interactive_hero_carousel: boolean;
    full_width_hero_image: boolean;
    modern_navigation: boolean;
    theme_toggle: boolean;
    bottom_dock_menu: boolean;
    runtime_hygiene: boolean;
  };
  issues: string[];
  rejections?: UiGateFailureDetail[];
  content_hash?: string;
  cache_hit?: boolean;
}

export interface ProjectUiAuditResult {
  passed: boolean;
  surface: UiSurfaceKind;
  surface_source: string;
  opt_out: boolean;
  advisories: string[];
  files_scanned: string[];
  has_no_purple: boolean;
  has_grad_tokens: boolean;
  missing_grad_tokens: string[];
  has_grad_mesh_or_ambient: boolean;
  has_full_glassmorphism: boolean;
  has_full_motion: boolean;
  has_3d_hero_carousel: boolean;
  has_creative_hero?: boolean;
  has_full_width_hero_image: boolean;
  oversized_nav_detected: boolean;
  has_theme_toggle: boolean;
  supports_system_theme?: boolean;
  has_bottom_dock: boolean;
  issues: string[];
  rejections?: UiGateFailureDetail[];
  content_hash?: string;
  cache_hit?: boolean;
}

const PLACEHOLDER_IMAGE_RE =
  /(?:picsum\.photos|via\.placeholder\.com|placehold\.co|placekitten\.com|dummyimage\.com)/i;

const UI_SCAN_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.svelte-kit',
  '.nuxt',
  '.angular',
  '.output',
  'dist',
  'build',
  'coverage'
]);

const UI_SCAN_EXTS = new Set([
  '.css',
  '.scss',
  '.html',
  '.htm',
  '.svelte',
  '.vue',
  '.astro',
  '.ts',
  '.tsx',
  '.jsx'
]);

function inspectFourGradientTokens(combined: string): {
  hasAllFourVars: boolean;
  distinctCount: number;
  missingVars: string[];
  hasMeshOrAmbient: boolean;
  hasAppliedGradient: boolean;
  passed: boolean;
} {
  const missingVars: string[] = [];
  const distinctValues = new Set<string>();
  for (const n of [1, 2, 3, 4]) {
    const varRe = new RegExp(`--grad-${n}\\s*:\\s*([^;}\\n]+)`, 'gi');
    let m: RegExpExecArray | null;
    let foundValue = '';
    while ((m = varRe.exec(combined)) !== null) {
      const val = (m[1] || '').trim();
      if (val && !val.startsWith('/*')) {
        foundValue = val;
        break;
      }
    }
    if (!foundValue) {
      missingVars.push(`--grad-${n}`);
    } else {
      distinctValues.add(foundValue.replace(/\s+/g, '').toLowerCase());
    }
  }
  const hasAllFourVars = missingVars.length === 0;
  const hasMeshOrAmbient =
    /--grad-(?:mesh|ambient)\s*:\s*[^;}\n]+/i.test(combined) ||
    /var\(\s*--grad-(?:mesh|ambient)\s*\)/i.test(combined);
  const hasAppliedGradient =
    /(?:(?:linear|radial|conic)-gradient\s*\(|var\(\s*--(?:(?:theme-)?grad(?:ient)?-(?:mesh|ambient|primary)|theme-gradient)\s*\))/i.test(
      combined
    );
  const passed = hasAllFourVars && distinctValues.size >= 4 && hasMeshOrAmbient && hasAppliedGradient;
  return {
    hasAllFourVars,
    distinctCount: distinctValues.size,
    missingVars,
    hasMeshOrAmbient,
    hasAppliedGradient,
    passed
  };
}

function hasOpaqueFlatCard(combined: string): boolean {
  const cardTagRe =
    /<(?:article\b([^>]*)>|(?:div|section|li|a|aside)\b([^>]*\bclass(?:Name)?=["'][^"']*\b(?:card|bento-card|bento-tile|product-card|feature-card|metric-card|content-card|glass-card)\b[^"']*["'][^>]*>))/gi;
  const opaqueTwBgRe =
    /\bbg-(?:white|black|zinc-\d+|slate-\d+|gray-\d+|neutral-\d+|stone-\d+)(?!\/)\b/i;
  const opaqueInlineBgRe = /background(?:-color)?\s*:\s*(?:#[0-9a-f]{3,8}\b|white\b|black\b)/i;
  const hasGlassMarker = (s: string): boolean =>
    /(?:glass-|artistic-glass|backdrop-blur|backdrop-filter\s*:\s*blur)/i.test(s);
  const cssDefinesCardGlass =
    /\.(?:card|bento-card|bento-tile|product-card|feature-card|metric-card|content-card|glass-card|glass-panel|glass-surface)\b[^}]*(?:backdrop-filter\s*:[^}]*(?:blur\([^)]+\)[^}]*saturate\(|saturate\([^)]+\)[^}]*blur\([^)]+\))|@apply[^}]*backdrop-blur)/i.test(
      combined
    );

  let cardMatch: RegExpExecArray | null;
  while ((cardMatch = cardTagRe.exec(combined)) !== null) {
    const attrs = cardMatch[1] || cardMatch[2] || '';
    if (opaqueTwBgRe.test(attrs) && !hasGlassMarker(attrs)) return true;
    if (opaqueInlineBgRe.test(attrs) && !hasGlassMarker(attrs)) return true;
    if (!hasGlassMarker(attrs) && !cssDefinesCardGlass) return true;
  }

  const cardCssRe =
    /\.(?:card|bento-card|bento-tile|product-card|feature-card|metric-card|content-card)\s*\{([^}]*)\}/gi;
  let cssMatch: RegExpExecArray | null;
  while ((cssMatch = cardCssRe.exec(combined)) !== null) {
    const body = cssMatch[1] || '';
    const hasFlatBg = opaqueInlineBgRe.test(body) && !/(?:rgba|hsla|color-mix|gradient)/i.test(body);
    if (hasFlatBg && !/backdrop-filter\s*:\s*blur/i.test(body)) return true;
  }
  return false;
}

/**
 * Verifies full glassmorphism across surfaces and cards: blur + saturate, translucent rgba/alpha
 * surface tokens, 1px luminous hairline borders, specular inset glow, and zero opaque flat cards.
 */
function hasFullGlassmorphism(combined: string): boolean {
  const hasBlurAndSaturate =
    /(?:backdrop-filter\s*:[^;}]*blur\([^)]+\)[^;}]*saturate\([^)]+\)|backdrop-filter\s*:[^;}]*saturate\([^)]+\)[^;}]*blur\([^)]+\)|backdrop-blur(?:-[a-z0-9[\]]+)?[^\n"']*backdrop-saturate|backdrop-saturate(?:-[a-z0-9[\]]+)?[^\n"']*backdrop-blur)/i.test(
      combined
    );
  const hasTranslucentSurface =
    /(?:rgba\([^)]+,\s*0?\.\d+\)|hsla\([^)]+,\s*0?\.\d+\)|(?:rgb|hsl|oklch|oklab|lab|lch)\([^)]+\/\s*(?:0?\.\d+|[1-9]\d?%)\s*\)|color-mix\([^)]*transparent|bg-(?:white|black|slate|zinc|neutral|stone|gray|[a-z]+-\d+|\[[^\]]+\])\/[1-9]\d?\b)/i.test(
      combined
    );
  const hasHairlineBorder =
    /(?:1px\s+solid\s+(?:rgba\(|hsla\(|color-mix\(|var\(--(?:border-hairline|theme-border|glass-border)|#)|border-color\s*:[^;}]*(?:rgba\(|hsla\(|color-mix\(|var\(--(?:border-hairline|theme-border|glass-border))|\bborder\b[^\n"']*border-(?:white|black|slate|zinc|neutral|\[var\(--border-hairline\)\]|\[[^\]]+\])(?:\/[0-9]+)?|border-(?:white|black|slate|zinc|neutral|\[var\(--border-hairline\)\]|\[[^\]]+\])(?:\/[0-9]+)?[^\n"']*\bborder\b)/i.test(
      combined
    );
  const hasSpecularHighlight =
    /(?:box-shadow\s*:[^;}]*(?:inset\b|var\(--glass-specular\))|inset\s+0\s+[0-9.]+px|--glass-specular|shadow-\[inset_)/i.test(
      combined
    );
  return (
    hasBlurAndSaturate &&
    hasTranslucentSurface &&
    hasHairlineBorder &&
    hasSpecularHighlight &&
    !hasOpaqueFlatCard(combined)
  );
}

/**
 * Verifies either an interactive 3D hero carousel (>=3 slides, controls, depth, motion)
 * OR a creative full-width hero composition (photographic <img> or frameless 3D + motion).
 */
function hasInteractive3dHeroCarousel(combined: string): { ok: boolean; mode: 'carousel' | 'creative-hero' | 'none'; reason?: string } {
  const hasMotion =
    /(?:transition\s*:|transition-(?:all|transform)|@keyframes|animate-|framer-motion|motion\/react|motion-v|svelte\/motion|from\s+['"]motion['"]|data-spring-physics|data-scroll-story|requestAnimationFrame|useScroll|useSpring)/i.test(
      combined
    );
  const hasCarouselAttr = /aria-roledescription=["']carousel["']/i.test(combined);
  if (!hasCarouselAttr) {
    const heroBanner = inspectFullWidthHeroBanner(combined);
    if (!heroBanner.ok) return { ok: false, mode: 'none', reason: heroBanner.reason };
    if (!hasMotion) return { ok: false, mode: 'none', reason: 'creative hero stage missing Framer Motion or scroll/transition animation' };
    return { ok: true, mode: 'creative-hero' };
  }
  const hasControls = /(?:Previous slide|Next slide|data-slide-dot|role=["']tab["']|ArrowRight|ArrowLeft|step\(|goTo\()/i.test(combined);
  if (!hasControls) return { ok: false, mode: 'none', reason: 'missing interactive prev/next/dot/keyboard carousel controls' };
  const tabCount = (combined.match(/role=["']tab["']/gi) || []).length;
  const dotCount = (combined.match(/data-slide-dot=["']\d+["']/gi) || []).length;
  const slideRoleCount = (combined.match(/aria-roledescription=["']slide["']/gi) || []).length;
  const renderedCount = Math.max(tabCount, dotCount, slideRoleCount);
  const hasDynamicLoop = /(?:slides\s*\.map|\{#each\s+slides|v-for=["'][^"']*slides|@for\s*\([^)]*slides)/i.test(combined);
  if (renderedCount > 0 && renderedCount < 3 && !hasDynamicLoop) {
    return { ok: false, mode: 'none', reason: `only ${renderedCount} hero carousel item(s) rendered; minimum 3 required` };
  }
  if (renderedCount === 0 && !hasDynamicLoop) {
    return { ok: false, mode: 'none', reason: 'missing >= 3 hero carousel slide indicators or slide loop' };
  }
  const has3dDepth =
    /(?:perspective\s*:|perspective-(?:none|dramatic|normal|midrange|distant|\[[^\]]+\])|transform-3d|preserve-3d|rotateX\(|rotateY\(|translateZ\(|translate3d\(|rotate-[xy]-|translate-z-|PerspectiveCamera|@threlte|@react-three\/fiber|TresCanvas|NgtCanvas)/i.test(
      combined
    );
  if (!has3dDepth || !hasMotion) return { ok: false, mode: 'none', reason: 'hero carousel missing 3D perspective/depth or motion animation' };
  const heroBanner = inspectFullWidthHeroBanner(combined);
  if (!heroBanner.ok) return { ok: false, mode: 'none', reason: heroBanner.reason };
  return { ok: true, mode: 'carousel' };
}

/**
 * Rejects oversized full-screen menu overlays and display-sized (>= 24px / >= 1.5rem) nav links.
 */
function hasOversizedNavOverlay(combined: string): boolean {
  const navBlockRe = /<nav\b([^>]*)>([\s\S]*?)<\/nav>/gi;
  const largeNavTextRe =
    /(?:^|[\s"';{])(?:text-(?:[2-9]xl|\[(?:2[4-9]|[3-9]\d|\d{3,})px\]|\[(?:1\.[5-9]|[2-9](?:\.\d+)?)(?:rem|em)\])|font-size\s*:\s*(?:(?:2[4-9]|[3-9]\d|\d{3,})px|(?:1\.[5-9]|[2-9](?:\.\d+)?)(?:rem|em)))/i;
  let navMatch: RegExpExecArray | null;
  while ((navMatch = navBlockRe.exec(combined)) !== null) {
    const attrs = navMatch[1] || '';
    const inner = navMatch[2] || '';
    const isFullViewportNav =
      /\binset-0\b/i.test(attrs) &&
      /(?:\bfixed\b|\babsolute\b|\bh-(?:screen|dvh|full)\b|\bmin-h-(?:screen|dvh|\[100d?vh\])\b|\bw-screen\b)/i.test(
        attrs
      );
    if (isFullViewportNav || largeNavTextRe.test(`${attrs} ${inner}`)) {
      return true;
    }
  }

  const overlayTagRe =
    /<(?:div|aside|section)\b[^>]*(?:id|aria-label|class)=["'][^"']*(?:mobile-?(?:menu|drawer)|nav-?(?:overlay|drawer|menu)|menu-?(?:overlay|drawer))[^"']*["'][^>]*>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = overlayTagRe.exec(combined)) !== null) {
    const tag = tagMatch[0];
    if (
      /\binset-0\b/i.test(tag) &&
      /(?:\bfixed\b|\babsolute\b|\bh-(?:screen|dvh)\b|\bmin-h-(?:screen|dvh|\[100d?vh\])\b)/i.test(
        tag
      )
    ) {
      return true;
    }
  }

  const cssRuleRe =
    /(?:^|[},\s])((?:\.(?:mobile-?(?:menu|drawer|nav)|nav-?(?:overlay|drawer|menu)|menu-?(?:overlay|drawer))|#(?:mobile-?(?:menu|drawer)|nav-?(?:overlay|drawer)|menu-?(?:overlay|drawer))|nav(?:\.[a-z0-9_-]+)?)(?:\s+[a-z0-9_.#>\s~+-]*)?)\s*\{([^}]*)\}/gi;
  let cssMatch: RegExpExecArray | null;
  while ((cssMatch = cssRuleRe.exec(combined)) !== null) {
    const selector = cssMatch[1] || '';
    const body = cssMatch[2] || '';
    const isOverlayContainer =
      /(?:menu|drawer|overlay|^nav(?:\.|$))/i.test(selector.trim()) &&
      !/(?:\s+a\b|\s+li\b|-link\b|-item\b)/i.test(selector);
    if (
      isOverlayContainer &&
      (/(?:^|[;\s])inset\s*:\s*0(?:\s|;|$)/i.test(body) ||
        /(?:^|[;\s])(?:min-)?height\s*:\s*100d?vh\b/i.test(body))
    ) {
      return true;
    }
    if (
      /(?:^|[;\s])font-size\s*:\s*(?:(?:2[4-9]|[3-9]\d|\d{3,})px|(?:1\.[5-9]|[2-9](?:\.\d+)?)(?:rem|em)|clamp\([^)]*(?:2[4-9]|[3-9]\d)px)/i.test(
        body
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Verifies a rendered dark/light/system theme toggle control, persistence/state switching,
 * and semantic CSS custom properties for dark, light, and system prefers-color-scheme modes.
 */
function hasThemeToggle(combined: string): { ok: boolean; supportsSystemTheme: boolean; reason?: string } {
  const supportsSystemTheme =
    /['"]system['"]/i.test(combined) &&
    /prefers-color-scheme/i.test(combined) &&
    /(?:matchMedia|@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\))/i.test(combined);
  const hasRenderedControl =
    /<(?:button|label|input|a)\b[^>]*(?:data-theme-toggle|aria-label=["'][^"']*(?:dark|light|theme|color\s*mode|appearance)[^"']*["']|id=["'][^"']*(?:theme-toggle|theme_toggle|color-mode|mode-toggle)[^"']*["'])/i.test(
      combined
    ) ||
    /<(?:button|label)\b[^>]*>(?:[^<]{0,60}(?:Dark|Light|Theme)\b[^<]{0,40})<\/(?:button|label)>/i.test(
      combined
    );
  if (!hasRenderedControl) {
    return {
      ok: false,
      supportsSystemTheme,
      reason: 'missing rendered dark/light mode toggle button or switch in UI'
    };
  }
  const hasToggleLogic =
    /(?:data-theme|classList\.(?:toggle|add|remove)\([^)]*['"]dark['"]|toggleTheme|setTheme|colorMode|themeMode)/i.test(
      combined
    ) &&
    /(?:['"]dark['"]|['"]light['"])/i.test(combined) &&
    /(?:localStorage|useColorMode|documentElement\.dataset\.theme|setAttribute\(['"]data-theme)/i.test(
      combined
    );
  if (!hasToggleLogic) {
    return {
      ok: false,
      supportsSystemTheme,
      reason: 'missing persisted dark/light theme toggle state logic (data-theme + localStorage)'
    };
  }
  const hasDarkVars =
    /(?:\[data-theme=["']dark["']\]|html\.dark|\.dark\b)\s*\{[^}]*--[a-z0-9-]+\s*:/i.test(
      combined
    );
  const hasLightVars =
    /(?:\[data-theme=["']light["']\]|html\.light|\.light\b|:root)\s*\{[^}]*--[a-z0-9-]+\s*:/i.test(
      combined
    );
  if (!hasDarkVars || !hasLightVars) {
    return {
      ok: false,
      supportsSystemTheme,
      reason: 'missing [data-theme="dark"] and [data-theme="light"] / :root CSS custom property tokens'
    };
  }
  return { ok: true, supportsSystemTheme };
}

/**
 * Verifies a rendered frosted-glass bottom menu dock with bottom-fixed layout, blur/saturate
 * glass surface, safe-area clearance, and >= 2 interactive destinations.
 */
function hasFrostedBottomDock(combined: string): { ok: boolean; reason?: string } {
  const dockTagRe =
    /<(nav|div|aside)\b([^>]*(?:data-bottom-dock|\b(?:bottom-dock|bottom-nav|dock-nav|dock-bar|mobile-dock)\b|aria-label=["'][^"']*(?:bottom|dock)[^"']*["'])[^>]*)>([\s\S]*?)<\/\1>/i;
  const dockMatch = dockTagRe.exec(combined);
  if (!dockMatch) {
    return {
      ok: false,
      reason: 'missing rendered bottom menu dock (<nav data-bottom-dock / .bottom-dock>)'
    };
  }
  const dockAttrs = dockMatch[2] || '';
  const dockInner = dockMatch[3] || '';
  const staticLinkCount = (dockInner.match(/<(?:a|button)\b/gi) || []).length;
  const hasDynamicItems = /(?:dockItems|bottomNav|navItems|\.map\(|#each|v-for|@for)/i.test(
    dockInner
  );
  if (staticLinkCount < 2 && !hasDynamicItems) {
    return {
      ok: false,
      reason: 'bottom menu dock must render at least 2 interactive navigation links or actions'
    };
  }
  const dockCssRe =
    /(?:\.(?:bottom-dock|bottom-nav|dock-nav|dock-bar|mobile-dock)|\[data-bottom-dock\])[^{]*\{([^}]*)\}/gi;
  let dockCssBody = '';
  let cssMatch: RegExpExecArray | null;
  while ((cssMatch = dockCssRe.exec(combined)) !== null) {
    dockCssBody += `\n${cssMatch[1] || ''}`;
  }
  const dockSurface = `${dockAttrs}\n${dockCssBody}`;
  const hasBottomFixed =
    /(?:\bfixed\b|position\s*:\s*fixed)/i.test(dockSurface) &&
    /(?:\bbottom-|bottom\s*:)/i.test(dockSurface);
  const hasFrostedGlass =
    /(?:backdrop-blur|backdrop-filter\s*:[^;}]*blur\()/i.test(dockSurface);
  if (!hasBottomFixed || !hasFrostedGlass) {
    return {
      ok: false,
      reason: 'bottom menu dock missing fixed bottom positioning or frosted-glass backdrop-filter blur'
    };
  }
  const hasSafeAreaAndTargets =
    /(?:env\(safe-area-inset-bottom\)|pb-20|pb-safe|44px|min-h-11|min-h-\[44px\]|h-11)/i.test(
      `${combined}`
    );
  if (!hasSafeAreaAndTargets) {
    return {
      ok: false,
      reason: 'bottom menu dock missing safe-area bottom clearance or >=44px tap targets'
    };
  }
  return { ok: true };
}

function collectProjectUiFiles(
  projectDir: string,
  candidateFiles: readonly string[] = []
): { combined: string; filesScanned: string[]; files: CollectedUiFile[] } {
  const seen = new Set<string>();
  const chunks: string[] = [];
  const filesScanned: string[] = [];
  const files: CollectedUiFile[] = [];
  const absRoot = path.resolve(projectDir);

  const ingestFile = (absPath: string): void => {
    if (seen.has(absPath) || filesScanned.length >= 300) return;
    seen.add(absPath);
    try {
      const st = fs.statSync(absPath);
      if (!st.isFile() || st.size > 512 * 1024) return;
      const ext = path.extname(absPath).toLowerCase();
      if (!UI_SCAN_EXTS.has(ext) || /\.(d\.ts|test\.[^.]+|spec\.[^.]+)$/i.test(absPath)) return;
      const content = fs.readFileSync(absPath, 'utf8');
      const relPath = path.relative(absRoot, absPath).replace(/\\/g, '/') || path.basename(absPath);
      chunks.push(content);
      filesScanned.push(relPath);
      files.push({ relPath, content, sha256: hashUiFileContent(content) });
    } catch { /* unreadable file skipped */ }
  };

  for (const relOrAbs of candidateFiles) {
    if (!relOrAbs) continue;
    ingestFile(path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(absRoot, relOrAbs));
  }

  const stack = fs.existsSync(absRoot) ? [absRoot] : [];
  while (stack.length > 0 && filesScanned.length < 300) {
    const dir = stack.pop() as string;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (filesScanned.length >= 300) break;
      if (entry.isDirectory()) {
        if (!UI_SCAN_SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) {
          stack.push(path.join(dir, entry.name));
        }
      } else if (entry.isFile()) {
        ingestFile(path.join(dir, entry.name));
      }
    }
  }

  return { combined: chunks.join('\n'), filesScanned, files };
}

/**
 * Collects authored UI source/stylesheets inside a project directory for audit verification.
 */
export function collectProjectUiSource(
  projectDir: string,
  candidateFiles: readonly string[] = []
): { combined: string; filesScanned: string[] } {
  const { combined, filesScanned } = collectProjectUiFiles(projectDir, candidateFiles);
  return { combined, filesScanned };
}

/**
 * Hard-blocking project audit for Jonin first-pass deliverables: enforces --grad-1..--grad-4 +
 * --grad-mesh/--grad-ambient, all-card full glassmorphism, 3+ item 3D interactive hero carousel,
 * compact frosted navigation, working dark/light toggle, bottom menu dock, and zero placeholders.
 */
export function auditProjectUiDirectory(
  projectDir: string,
  candidateFiles: readonly string[] = [],
  options: ProjectUiAuditOptions = {}
): ProjectUiAuditResult {
  const { combined, filesScanned, files } = collectProjectUiFiles(projectDir, candidateFiles);
  const detected = options.surface
    ? { surface: options.surface, source: 'explicit', optOut: false }
    : detectProjectUiSurface(projectDir, combined, filesScanned);
  const surface = detected.surface;
  const optOut = options.optOut === true || detected.optOut;
  const contentHash = computeProjectUiContentHash(files, { surface, surfaceSource: detected.source, optOut });
  const cached = getCachedProjectAudit<ProjectUiAuditResult>(contentHash);
  if (cached) return cached;
  const blockingGates = new Set(optOut ? [] : SURFACE_BLOCKING_GATES[surface]);

  const noPurple = inspectNoPurpleColors(combined, files);
  const grad = inspectFourGradientTokens(combined);
  const glassOk = hasFullGlassmorphism(combined);
  const opaqueCard = hasOpaqueFlatCard(combined);
  const fullMotion = inspectFullMotionChoreography(combined, files);
  const heroBanner = inspectFullWidthHeroBanner(combined);
  const carousel = hasInteractive3dHeroCarousel(combined);
  const oversizedNav = hasOversizedNavOverlay(combined);
  const themeToggle = hasThemeToggle(combined);
  const bottomDock = hasFrostedBottomDock(combined);
  const hasPlaceholder = PLACEHOLDER_IMAGE_RE.test(combined);
  const runtimeHygiene = inspectRuntimeHygiene(combined);

  const findings: Array<{ gate: string; message: string }> = [];
  if (!noPurple.ok && noPurple.violation) {
    findings.push({ gate: 'no_purple', message: `Prohibited purple/violet/indigo palette detected (${noPurple.violation.pattern}) — ban purple across all 4 frameworks.` });
  }
  if (!grad.hasAllFourVars) {
    findings.push({ gate: 'grad_tokens', message: `Missing required CSS custom properties (${grad.missingVars.join(', ')}) — first-pass stylesheets must declare --grad-1..--grad-4.` });
  } else if (grad.distinctCount < 4) {
    findings.push({ gate: 'grad_tokens', message: 'Declared --grad-1..--grad-4 tokens must carry 4 distinct harmonious color values.' });
  }
  if (!grad.hasMeshOrAmbient || !grad.hasAppliedGradient) {
    findings.push({ gate: 'grad_tokens', message: 'Missing --grad-mesh / --grad-ambient gradient token applied to ambient canvas/hero surfaces.' });
  }
  if (!glassOk) {
    findings.push({
      gate: 'glassmorphism',
      message: opaqueCard
        ? 'Detected flat/opaque card surface without full glassmorphism — ALL cards (product/feature/bento/content) must render backdrop-filter: blur(...) saturate(...), translucent background, 1px hairline border, and specular inset 0 1px 0 glow.'
        : 'Missing Full Glassmorphism across card/UI surfaces (requires blur + saturate, translucent rgba, 1px hairline border, and specular inset 0 1px 0 glow).'
    });
  }
  if (!fullMotion.ok) {
    findings.push({ gate: 'framer_motion', message: `Missing Full Framer Motion Choreography (${fullMotion.reason || 'require motion/react, motion-v, svelte/motion, or motion springs + stagger + scroll choreography'}).` });
  }
  if (!carousel.ok) {
    findings.push({ gate: 'carousel', message: `Missing full-width hero carousel or creative hero composition (${carousel.reason || 'requires w-full edge-to-edge photographic <img> or frameless 3D hero stage'}).` });
  }
  if (oversizedNav) {
    findings.push({ gate: 'nav', message: 'Detected oversized full-screen or display-font (>= 24px) navigation overlay — use a compact frosted-glass navigation bar or compact popover/command pill.' });
  }
  if (!themeToggle.ok) {
    findings.push({ gate: 'theme_toggle', message: `Missing working Dark/Light mode toggle (${themeToggle.reason || 'rendered toggle button + persisted data-theme + CSS variables'}).` });
  }
  if (!bottomDock.ok) {
    findings.push({ gate: 'bottom_dock', message: `Missing frosted-glass Bottom Menu Dock (${bottomDock.reason || 'fixed bottom frosted dock + safe-area + >=44px links'}).` });
  }
  if (hasPlaceholder) {
    findings.push({ gate: 'placeholder', message: 'Detected generic placeholder image host (picsum.photos / placeholder) — use curated/local brand assets.' });
  }
  if (!runtimeHygiene.ok && runtimeHygiene.issue) {
    findings.push({ gate: 'runtime_hygiene', message: runtimeHygiene.issue.message });
  }

  const issues: string[] = [];
  const advisories: string[] = [];
  for (const f of findings) {
    if (blockingGates.has(f.gate)) issues.push(f.message);
    else advisories.push(`${f.message}${optOut ? ' [waived: UI gate opt-out]' : ` [advisory: not required on the ${surface} surface]`}`);
  }

  const noPurpleCtx = { ok: noPurple.ok, reason: noPurple.violation?.reason, pattern: noPurple.violation?.pattern, file: noPurple.violation?.file, line: noPurple.violation?.line };
  const rejections = issues.length > 0
    ? buildUiRejectionDetails(files, { noPurple: noPurpleCtx, grad, glassOk, opaqueCard, carousel, oversizedNav, themeToggle, bottomDock, hasPlaceholder, hasMotionOrScroll: fullMotion.ok, motionReason: fullMotion.reason, runtimeHygiene }, blockingGates)
    : [];

  return setCachedProjectAudit<ProjectUiAuditResult>(contentHash, {
    passed: issues.length === 0, surface, surface_source: detected.source, opt_out: optOut, advisories, files_scanned: filesScanned,
    has_no_purple: noPurple.ok,
    has_grad_tokens: grad.hasAllFourVars && grad.distinctCount >= 4,
    missing_grad_tokens: grad.missingVars,
    has_grad_mesh_or_ambient: grad.hasMeshOrAmbient,
    has_full_glassmorphism: glassOk,
    has_full_motion: fullMotion.ok,
    has_3d_hero_carousel: carousel.ok && carousel.mode === 'carousel',
    has_creative_hero: carousel.ok && carousel.mode === 'creative-hero',
    has_full_width_hero_image: heroBanner.ok && heroBanner.hasHeroImage,
    oversized_nav_detected: oversizedNav,
    has_theme_toggle: themeToggle.ok,
    supports_system_theme: themeToggle.supportsSystemTheme,
    has_bottom_dock: bottomDock.ok,
    issues, rejections, content_hash: contentHash
  });
}

/** Audits rendered HTML/CSS/source against Konoha's Modern UI/UX quality contract. */
export function auditModernFrontendUi(html = '', sourceCode = ''): ModernUiAuditResult {
  const rawHtml = String(html || '');
  const rawSource = String(sourceCode || '');
  const contentHash = computeInlineUiContentHash(rawHtml, rawSource);
  const cached = getCachedModernAudit<ModernUiAuditResult>(contentHash);
  if (cached) return cached;
  const combined = `${rawHtml}\n${rawSource}`;
  const noPurple = inspectNoPurpleColors(combined);
  const hasPlaceholderImages = PLACEHOLDER_IMAGE_RE.test(combined);
  const gradInfo = inspectFourGradientTokens(combined);
  const hasFourGradient = gradInfo.passed;
  const opaqueCard = hasOpaqueFlatCard(combined);
  const hasGlass = hasFullGlassmorphism(combined);
  const fullMotion = inspectFullMotionChoreography(combined);
  const hasMotionOrScroll = fullMotion.ok;
  const heroBanner = inspectFullWidthHeroBanner(combined);
  const carouselCheck = hasInteractive3dHeroCarousel(combined);
  const hasCarousel = carouselCheck.ok;
  const oversizedNav = hasOversizedNavOverlay(combined);
  const hasNav = /<nav\b/i.test(combined) && /(?:backdrop-blur|command|drawer|pill|glass|rounded-full|aria-label)/i.test(combined) && !oversizedNav;
  const themeCheck = hasThemeToggle(combined);
  const dockCheck = hasFrostedBottomDock(combined);
  const runtimeHygiene = inspectRuntimeHygiene(combined);

  const checks = {
    no_purple_palette: noPurple.ok,
    no_placeholder_images: !hasPlaceholderImages,
    four_gradient_color_system: hasFourGradient,
    glassmorphism_surface: hasGlass,
    motion_or_scroll_effects: hasMotionOrScroll,
    interactive_hero_carousel: hasCarousel,
    full_width_hero_image: heroBanner.ok && heroBanner.hasHeroImage,
    modern_navigation: hasNav,
    theme_toggle: themeCheck.ok,
    bottom_dock_menu: dockCheck.ok,
    runtime_hygiene: runtimeHygiene.ok
  };
  const issues: string[] = [];
  if (!noPurple.ok && noPurple.violation) {
    issues.push(`Prohibited purple/violet/indigo color detected (${noPurple.violation.pattern}) — purple palettes are blocked across all 4 frameworks.`);
  }
  if (hasPlaceholderImages) {
    issues.push('Detected generic placeholder image host (picsum.photos / placeholder) — use curated/local brand assets.');
  }
  if (!hasFourGradient) {
    issues.push(
      !gradInfo.hasAllFourVars
        ? `Missing 4-gradient CSS tokens (${gradInfo.missingVars.join(', ')}) — requires --grad-1..--grad-4 plus --grad-mesh / --grad-ambient.`
        : 'Missing 4-gradient color system (requires 4 distinct --grad-1..--grad-4 colors plus --grad-mesh / --grad-ambient across ambient canvas/mesh/hero/accent surfaces).'
    );
  }
  if (!hasGlass) {
    issues.push(
      opaqueCard
        ? 'Detected flat/opaque card surface without full glassmorphism — ALL cards must render backdrop-filter: blur(...) saturate(...), translucent surface, 1px hairline border, and specular inset 0 1px 0 glow.'
        : 'Missing Full Glassmorphism surface styling (requires backdrop-filter: blur(...) saturate(...), translucent rgba surface tokens, 1px luminous hairline border, and specular inset inner-glow).'
    );
  }
  if (!hasMotionOrScroll) {
    issues.push(`Missing Full Framer Motion Choreography (${fullMotion.reason || 'requires full Framer Motion / Motion springs, stagger, layout/AnimatePresence, and scroll choreography'}).`);
  }
  if (!hasCarousel) {
    issues.push(`Missing full-width hero carousel or creative hero composition (${carouselCheck.reason || 'w-full edge-to-edge <img> or frameless 3D hero stage'}).`);
  }
  if (!hasNav) {
    issues.push(
      oversizedNav
        ? 'Detected oversized full-screen or display-font (>= 24px) navigation overlay — use a compact frosted-glass navigation bar or compact popover/command pill (14px-16px nav items, 44px touch targets).'
        : 'Missing Unique Modern Navigation Menu markup (accessible frosted/styled <nav>).'
    );
  }
  if (!themeCheck.ok) {
    issues.push(`Missing Dark/Light Mode Toggle (${themeCheck.reason || 'rendered toggle button updating data-theme + CSS variables'}).`);
  }
  if (!dockCheck.ok) {
    issues.push(`Missing Frosted-Glass Bottom Menu Dock (${dockCheck.reason || 'fixed bottom frosted dock + safe-area + >=44px targets'}).`);
  }
  if (!runtimeHygiene.ok && runtimeHygiene.issue) {
    issues.push(runtimeHygiene.issue.message);
  }
  const passedCount = Object.values(checks).filter(Boolean).length;
  const noPurpleCtx = { ok: noPurple.ok, reason: noPurple.violation?.reason, pattern: noPurple.violation?.pattern };
  const rejections = issues.length > 0
    ? buildUiRejectionDetails([{ relPath: 'rendered.html', content: combined, sha256: contentHash }], { noPurple: noPurpleCtx, grad: gradInfo, glassOk: hasGlass, opaqueCard, carousel: carouselCheck, oversizedNav, themeToggle: themeCheck, bottomDock: dockCheck, hasPlaceholder: hasPlaceholderImages, hasMotionOrScroll, motionReason: fullMotion.reason, runtimeHygiene })
    : [];
  return setCachedModernAudit<ModernUiAuditResult>(contentHash, {
    passed: issues.length === 0, score: `${passedCount}/${Object.keys(checks).length}`, placeholder_images_detected: hasPlaceholderImages, hero_layout_mode: carouselCheck.mode, supports_system_theme: themeCheck.supportsSystemTheme, checks, issues, rejections, content_hash: contentHash
  });
}
