import * as crypto from 'node:crypto';

export interface UiGateFailureDetail {
  check: string;
  pattern: string;
  expected: string;
  file: string;
  line: number;
  location: string;
}

export interface CollectedUiFile {
  relPath: string;
  content: string;
  sha256: string;
}

const MAX_CACHE_ENTRIES = 256;
const projectAuditCache = new Map<string, object>();
const inlineAuditCache = new Map<string, object>();
const renderedHtmlCache = new Map<string, object>();

interface AuditableCacheShape {
  issues?: unknown[];
  advisories?: unknown[];
  files_scanned?: unknown[];
  missing_grad_tokens?: unknown[];
  rejections?: UiGateFailureDetail[];
  checks?: Record<string, unknown>;
}

function setBounded(cache: Map<string, object>, key: string, value: object): void {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

function cloneAuditPayload<T extends object>(obj: T, hit: boolean): T {
  const src = obj as T & AuditableCacheShape;
  const patched: AuditableCacheShape & { cache_hit: boolean } = { cache_hit: hit };
  if (Array.isArray(src.issues)) patched.issues = [...src.issues];
  if (Array.isArray(src.advisories)) patched.advisories = [...src.advisories];
  if (Array.isArray(src.files_scanned)) patched.files_scanned = [...src.files_scanned];
  if (Array.isArray(src.missing_grad_tokens)) patched.missing_grad_tokens = [...src.missing_grad_tokens];
  if (Array.isArray(src.rejections)) {
    patched.rejections = src.rejections.map((r) => ({ ...r }));
  }
  if (src.checks && typeof src.checks === 'object') {
    patched.checks = { ...src.checks };
  }
  return Object.assign({}, obj, patched) as T;
}

export function hashUiFileContent(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function computeProjectUiContentHash(
  files: readonly CollectedUiFile[],
  meta: { surface: string; surfaceSource: string; optOut: boolean }
): string {
  const hash = crypto.createHash('sha256');
  hash.update(`surface=${meta.surface};source=${meta.surfaceSource};optOut=${meta.optOut ? '1' : '0'}\n`);
  for (const f of files) {
    hash.update(f.relPath);
    hash.update('\0');
    hash.update(f.sha256);
    hash.update('\n');
  }
  return hash.digest('hex');
}

export function computeInlineUiContentHash(html: string, sourceCode: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(html);
  hash.update('\0');
  hash.update(sourceCode);
  return hash.digest('hex');
}

export function computeRenderedHtmlCacheKey(
  html: string,
  combinedSource: string,
  viewportsKey: string,
  requireMotionAnd3d: boolean,
  requireModernUi: boolean
): string {
  const hash = crypto.createHash('sha256');
  hash.update(html);
  hash.update('\0');
  hash.update(combinedSource);
  hash.update('\0');
  hash.update(`${viewportsKey}|m=${requireMotionAnd3d ? 1 : 0}|u=${requireModernUi ? 1 : 0}`);
  return hash.digest('hex');
}

export function getCachedProjectAudit<T extends object>(contentHash: string): T | null {
  const hit = projectAuditCache.get(contentHash);
  if (!hit) return null;
  projectAuditCache.delete(contentHash);
  projectAuditCache.set(contentHash, hit);
  return cloneAuditPayload(hit as T, true);
}

export function setCachedProjectAudit<T extends object>(contentHash: string, result: T): T {
  const stored = cloneAuditPayload(result, false);
  setBounded(projectAuditCache, contentHash, stored);
  return cloneAuditPayload(stored, false);
}

export function getCachedModernAudit<T extends object>(contentHash: string): T | null {
  const hit = inlineAuditCache.get(contentHash);
  if (!hit) return null;
  inlineAuditCache.delete(contentHash);
  inlineAuditCache.set(contentHash, hit);
  return cloneAuditPayload(hit as T, true);
}

export function setCachedModernAudit<T extends object>(contentHash: string, result: T): T {
  const stored = cloneAuditPayload(result, false);
  setBounded(inlineAuditCache, contentHash, stored);
  return cloneAuditPayload(stored, false);
}

export function getCachedRenderedHtml<T extends object>(contentHash: string): T | null {
  const hit = renderedHtmlCache.get(contentHash);
  if (!hit) return null;
  renderedHtmlCache.delete(contentHash);
  renderedHtmlCache.set(contentHash, hit);
  return cloneAuditPayload(hit as T, true);
}

export function setCachedRenderedHtml<T extends object>(contentHash: string, result: T): T {
  const stored = cloneAuditPayload(result, false);
  setBounded(renderedHtmlCache, contentHash, stored);
  return cloneAuditPayload(stored, false);
}

function lineNumberAt(content: string, index: number): number {
  if (index <= 0) return 1;
  let line = 1;
  for (let i = 0; i < index && i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function findMatchLocation(
  files: readonly CollectedUiFile[],
  pattern: RegExp
): { file: string; line: number; snippet: string } | null {
  const flags = pattern.flags.replace(/g/g, '');
  const singleRe = new RegExp(pattern.source, flags);
  for (const f of files) {
    const match = singleRe.exec(f.content);
    if (match) {
      return {
        file: f.relPath,
        line: lineNumberAt(f.content, match.index),
        snippet: match[0].replace(/\s+/g, ' ').trim().slice(0, 80)
      };
    }
  }
  return null;
}

function findPreferredLocation(
  files: readonly CollectedUiFile[],
  preferredExts: readonly string[],
  anchorRe?: RegExp
): { file: string; line: number } {
  if (anchorRe) {
    const anchored = findMatchLocation(files, anchorRe);
    if (anchored) return { file: anchored.file, line: anchored.line };
  }
  const preferred = files.find((f) => {
    const dot = f.relPath.lastIndexOf('.');
    const ext = dot >= 0 ? f.relPath.slice(dot).toLowerCase() : '';
    return preferredExts.includes(ext);
  });
  const chosen = preferred || files[0];
  return { file: chosen ? chosen.relPath : 'ui-source', line: 1 };
}

const CSS_EXTS = ['.css', '.scss'];
const MARKUP_EXTS = ['.html', '.htm', '.svelte', '.vue', '.astro', '.tsx', '.jsx'];
const PLACEHOLDER_HOST_RE = /(?:picsum\.photos|via\.placeholder\.com|placehold\.co|placekitten\.com|dummyimage\.com)/i;
const OPAQUE_CARD_LOC_RE = /<(?:article|motion\.article)\b[^>]*|<(?:div|section|li|a|aside|nav)\b[^>]*\bclass(?:Name)?=["'][^"']*\b(?:card|inner-card|nested-card|bento-card|bento-tile|product-card|feature-card|metric-card|content-card|glass-card|promo-banner|popover|menu-popover|nav-popover)\b[^"']*["'][^>]*>|\bbg-(?:white|black|zinc-\d+|slate-\d+|gray-\d+|neutral-\d+|stone-\d+|\[(?:var\(--(?:bg-surface|surface|bg-canvas|card-bg)\)|#[0-9a-f]{3,8})\])(?!\/)\b|background(?:-color)?\s*:\s*var\(--(?:bg-surface|surface)\)/i;
const OVERSIZED_NAV_LOC_RE = /<(?:nav|div|aside|section)\b[^>]*(?:inset-0|mobile-?menu|nav-?overlay|menu-?overlay)|(?:text-(?:[2-9]xl|\[(?:2[4-9]|[3-9]\d|\d{3,})px\])|font-size\s*:\s*(?:2[4-9]|[3-9]\d|\d{3,})px)/i;

export interface RuntimeHygieneIssue {
  pattern: string;
  message: string;
  re: RegExp;
}

const DEPRECATED_THREE_CLOCK_RE = /\b(?:new\s+(?:THREE\.)?Clock\s*\(|THREE\.Clock\b)/;
const REMOVED_SHADOW_MAP_RE = /\bPCFSoftShadowMap\b|<Canvas\b[^>]*\bshadows(?:\s*=\s*\{?\s*true\s*\}?)?(?=[\s>])/;
const SMOOTH_HTML_CSS_RE = /(?:html|:root)[^{]*\{[^}]*scroll-behavior\s*:\s*smooth/i;

export function inspectRuntimeHygiene(combined: string): { ok: boolean; issue?: RuntimeHygieneIssue } {
  if (DEPRECATED_THREE_CLOCK_RE.test(combined)) {
    return {
      ok: false,
      issue: {
        pattern: 'THREE.Clock',
        message: 'Deprecated THREE.Clock detected — use THREE.Timer or requestAnimationFrame delta timing.',
        re: DEPRECATED_THREE_CLOCK_RE
      }
    };
  }
  if (REMOVED_SHADOW_MAP_RE.test(combined)) {
    return {
      ok: false,
      issue: {
        pattern: 'PCFSoftShadowMap',
        message: 'Removed PCFSoftShadowMap / bare <Canvas shadows> detected — use THREE.PCFShadowMap.',
        re: REMOVED_SHADOW_MAP_RE
      }
    };
  }
  if (
    SMOOTH_HTML_CSS_RE.test(combined) &&
    /<html\b/i.test(combined) &&
    !/data-scroll-behavior\s*=\s*["']smooth["']/i.test(combined)
  ) {
    return {
      ok: false,
      issue: {
        pattern: 'scroll-behavior: smooth',
        message: 'CSS sets scroll-behavior: smooth on <html> without data-scroll-behavior="smooth" on the <html> element.',
        re: SMOOTH_HTML_CSS_RE
      }
    };
  }
  return { ok: true };
}

export interface GateCheckContext {
  noPurple?: { ok: boolean; reason?: string; pattern?: string; file?: string; line?: number };
  grad: {
    hasAllFourVars: boolean;
    distinctCount: number;
    missingVars: string[];
    hasMeshOrAmbient: boolean;
    hasAppliedGradient: boolean;
    hasScreenBlendWashout?: boolean;
  };
  glassOk: boolean;
  opaqueCard: boolean;
  missingNavGlass?: boolean;
  carousel: { ok: boolean; reason?: string };
  oversizedNav: boolean;
  themeToggle: { ok: boolean; reason?: string };
  bottomDock: { ok: boolean; reason?: string };
  hasPlaceholder: boolean;
  hasMotionOrScroll?: boolean;
  motionReason?: string;
  runtimeHygiene?: { ok: boolean; issue?: RuntimeHygieneIssue };
}

export function buildUiRejectionDetails(
  files: readonly CollectedUiFile[],
  ctx: GateCheckContext,
  blockingGates?: Set<string>
): UiGateFailureDetail[] {
  const details: UiGateFailureDetail[] = [];
  const isBlocking = (gate: string): boolean => !blockingGates || blockingGates.has(gate);

  const pushDetail = (check: string, pattern: string, expected: string, loc: { file: string; line: number }): void => {
    details.push({
      check,
      pattern,
      expected,
      file: loc.file,
      line: loc.line,
      location: `${loc.file}:${loc.line}`
    });
  };

  if (isBlocking('no_purple') && ctx.noPurple && !ctx.noPurple.ok) {
    const loc = ctx.noPurple.file && ctx.noPurple.line
      ? { file: ctx.noPurple.file, line: ctx.noPurple.line }
      : findPreferredLocation(files, CSS_EXTS, /purple|violet|indigo|fuchsia|--grad-|--g1/i);
    pushDetail(
      'no_purple',
      ctx.noPurple.pattern || 'banned-color-or-hardcoded-js-color',
      ctx.noPurple.reason || 'Banned 234-355deg purple/indigo/violet/magenta/pink, neon cyan (C>0.14), electric lime, #3B82F6/blue-*, banned gradient combos, or hardcoded JS color literal; use token-driven analogous OKLCH colors',
      loc
    );
  }

  if (isBlocking('placeholder') && ctx.hasPlaceholder) {
    const match = findMatchLocation(files, PLACEHOLDER_HOST_RE) || { ...findPreferredLocation(files, MARKUP_EXTS), snippet: 'picsum.photos' };
    pushDetail('placeholder', match.snippet, 'Replace placeholder image URLs with curated or local brand assets', match);
  }

  if (isBlocking('grad_tokens') && (ctx.grad.hasScreenBlendWashout || !ctx.grad.hasAllFourVars || ctx.grad.distinctCount < 4 || !ctx.grad.hasMeshOrAmbient || !ctx.grad.hasAppliedGradient)) {
    if (ctx.grad.hasScreenBlendWashout) {
      const match = findMatchLocation(files, /background-blend-mode\s*:\s*screen\b|\bbg-blend-screen\b/i);
      const loc = match ? { file: match.file, line: match.line } : findPreferredLocation(files, CSS_EXTS, /background-blend-mode|bg-blend-screen/i);
      pushDetail('grad_tokens', match ? match.snippet : 'background-blend-mode: screen', 'Remove background-blend-mode: screen / bg-blend-screen washout on ambient/canvas gradient surfaces', loc);
    } else {
      const loc = findPreferredLocation(files, CSS_EXTS, /--(?:grad-1|g1)\s*:|:root/i);
      const pattern = !ctx.grad.hasAllFourVars
        ? ctx.grad.missingVars.join(', ')
        : (ctx.grad.distinctCount < 4 ? '--g1..--g4 / --grad-1..--grad-4 (4 distinct stops)' : (!ctx.grad.hasAppliedGradient ? 'var(--grad-mesh) / var(--grad-ambient)' : '--grad-mesh / --grad-ambient'));
      pushDetail('grad_tokens', pattern, 'Declare 4 distinct analogous OKLCH --g1..--g4 / --grad-1..--grad-4 tokens (C<=0.13 light / <=0.10 dark, monotonic L gap>=0.12, tinted --bg) + --grad-mesh/--grad-ambient and apply var(--grad-*)', loc);
    }
  }

  if (isBlocking('glassmorphism') && !ctx.glassOk) {
    const match = ctx.opaqueCard ? findMatchLocation(files, OPAQUE_CARD_LOC_RE) : null;
    const loc = match
      ? { file: match.file, line: match.line }
      : findPreferredLocation(files, CSS_EXTS, ctx.missingNavGlass ? /<nav\b|\.glass-nav|\.nav-capsule/i : /\.(?:card|glass-card|bento-tile|product-card)\b/i);
    const pattern = match ? match.snippet : (ctx.missingNavGlass ? '<nav> missing glassmorphism' : 'backdrop-filter: blur(var(--glass-blur)) saturate(180%) + token tint + 1px border + inset 0 1px 0 + @supports fallback');
    const expected = ctx.missingNavGlass
      ? 'Desktop nav, popovers, and mobile bottom dock must apply single-blur frosted-glass (20px light / 24px dark via --glass-blur, saturate(180%)), token-tinted --glass-bg, 1px hairline border, inset 0 1px 0 highlight, and @supports fallback'
      : 'All cards, banners, carousels, and menus must use single-blur glass (20px light / 24px dark via --glass-blur), token-tinted --glass-bg, 1px --glass-border, inset 0 1px 0 highlight, @supports not (backdrop-filter: blur(1px)) fallback, >=4.5:1 worst-case stop contrast, and NO glass-on-glass stacking or neon glow';
    pushDetail('glassmorphism', pattern, expected, loc);
  }

  if (isBlocking('framer_motion') && ctx.hasMotionOrScroll === false) {
    const loc = findPreferredLocation(files, MARKUP_EXTS, /:hover\s*\{[^}]*transform|nav-pill|bottom-dock|data-bottom-dock|motion\/react|motion-v|svelte\/motion|@keyframes|data-reveal/i);
    pushDetail(
      'framer_motion',
      'JS-driven Motion / Three.js / WebGL / Canvas / WAAPI / RAF / GSAP / SVG script',
      ctx.motionReason || 'Implement JS-driven motion/effects (Motion, Three.js/WebGL, Canvas 2D, WAAPI, RAF, GSAP, or SVG script) with framework lifecycle cleanup and token-driven JS colors (CSS-only transitions/@keyframes rejected)',
      loc
    );
  }

  if (isBlocking('carousel') && !ctx.carousel.ok) {
    const loc = findPreferredLocation(files, MARKUP_EXTS, /aria-roledescription=["']carousel["']/i);
    pushDetail('carousel', ctx.carousel.reason || 'aria-roledescription="carousel"', 'Render a full-width edge-to-edge interactive 3D hero carousel with photographic <img> banner, >= 3 slides, prev/next/tab controls, 3D perspective, and Motion animation', loc);
  }

  if (isBlocking('nav') && (ctx.oversizedNav || (ctx.hasMotionOrScroll !== undefined && !findMatchLocation(files, /<nav\b/i)))) {
    const match = findMatchLocation(files, OVERSIZED_NAV_LOC_RE);
    const loc = match ? { file: match.file, line: match.line } : findPreferredLocation(files, MARKUP_EXTS, /<nav\b/i);
    pushDetail('nav', match ? match.snippet : '<nav ...>', 'Use a compact frosted-glass <nav> bar or popover pill (14px-16px links, >=44px targets; no inset-0 or >=24px overlay)', loc);
  }

  if (isBlocking('theme_toggle') && !ctx.themeToggle.ok) {
    const loc = findPreferredLocation(files, MARKUP_EXTS, /data-theme-toggle|data-theme/i);
    pushDetail('theme_toggle', ctx.themeToggle.reason || 'data-theme-toggle + localStorage + [data-theme="dark"|"light"]', 'Render a Dark/Light theme toggle control persisting data-theme and defining dark/light CSS variables', loc);
  }

  if (isBlocking('bottom_dock') && !ctx.bottomDock.ok) {
    const loc = findPreferredLocation(files, MARKUP_EXTS, /data-bottom-dock|\.bottom-dock/i);
    pushDetail('bottom_dock', ctx.bottomDock.reason || 'data-bottom-dock / .bottom-dock fixed bottom + backdrop-filter', 'Render a fixed frosted-glass bottom menu dock (position: fixed; bottom: ...; backdrop-filter: blur(...)) with >=2 links, safe-area clearance, and >=44px tap targets', loc);
  }

  if (isBlocking('runtime_hygiene') && ctx.runtimeHygiene && !ctx.runtimeHygiene.ok && ctx.runtimeHygiene.issue) {
    const match = findMatchLocation(files, ctx.runtimeHygiene.issue.re);
    const loc = match ? { file: match.file, line: match.line } : findPreferredLocation(files, MARKUP_EXTS);
    pushDetail('runtime_hygiene', ctx.runtimeHygiene.issue.pattern, ctx.runtimeHygiene.issue.message, loc);
  }

  return details;
}

export interface RgbaColor01 {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function stripCssAndJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(^|[\s;{}()])\/\/[^\n]*/gm, '$1');
}

export function wrapHue(h: number): number {
  return ((h % 360) + 360) % 360;
}

export function hexToRgb01(hexRaw: string): [number, number, number] | null {
  const hex = hexRaw.replace(/^#/, '').trim();
  if (hex.length === 3 || hex.length === 4) {
    return [parseInt(hex[0] + hex[0], 16) / 255, parseInt(hex[1] + hex[1], 16) / 255, parseInt(hex[2] + hex[2], 16) / 255];
  }
  if (hex.length === 6 || hex.length === 8) {
    return [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255];
  }
  return null;
}

export function rgb01ToHsl(r: number, g: number, b: number): { hue: number; saturation: number; lightness: number; delta: number } {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  if (delta === 0) return { hue: 0, saturation: 0, lightness, delta: 0 };
  const saturation = delta / Math.max(0.0001, 1 - Math.abs(2 * lightness - 1));
  const hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return { hue: wrapHue(hue * 60), saturation, lightness, delta };
}

export function rgb01ToOklch(r: number, g: number, b: number): { l: number; c: number; h: number } {
  const toLin = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const lr = toLin(r), lg = toLin(g), lb = toLin(b);
  const l_ = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m_ = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s_ = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const l = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const bVal = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  const c = Math.hypot(a, bVal);
  return { l, c, h: c < 1e-5 ? 0 : wrapHue((Math.atan2(bVal, a) * 180) / Math.PI) };
}

export function relativeLuminanceRgb01(r: number, g: number, b: number): number {
  const lin = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export function wcagContrastRatio(l1: number, l2: number): number {
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function oklchToRgb01(l: number, c: number, hDeg: number): [number, number, number] {
  const rad = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(rad), b = c * Math.sin(rad);
  const lms = [(l + 0.3963377774 * a + 0.2158037573 * b) ** 3, (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, (l - 0.0894841775 * a - 1.291485548 * b) ** 3];
  const lin = [
    4.0767416621 * lms[0] - 3.3077115913 * lms[1] + 0.2309699292 * lms[2],
    -1.2684380046 * lms[0] + 2.6097574011 * lms[1] - 0.3413193965 * lms[2],
    -0.0041960863 * lms[0] - 0.7034186147 * lms[1] + 1.707614701 * lms[2]
  ];
  return [
    Math.min(1, Math.max(0, lin[0] <= 0.0031308 ? 12.92 * lin[0] : 1.055 * lin[0] ** (1 / 2.4) - 0.055)),
    Math.min(1, Math.max(0, lin[1] <= 0.0031308 ? 12.92 * lin[1] : 1.055 * lin[1] ** (1 / 2.4) - 0.055)),
    Math.min(1, Math.max(0, lin[2] <= 0.0031308 ? 12.92 * lin[2] : 1.055 * lin[2] ** (1 / 2.4) - 0.055))
  ];
}

function hslToRgb01(hDeg: number, sPct: number, lPct: number): [number, number, number] {
  const h = wrapHue(hDeg) / 360, s = Math.max(0, Math.min(1, sPct / 100)), l = Math.max(0, Math.min(1, lPct / 100));
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const hue2rgb = (t: number): number => {
    const tt = ((t % 1) + 1) % 1;
    return tt < 1 / 6 ? p + (q - p) * 6 * tt : tt < 1 / 2 ? q : tt < 2 / 3 ? p + (q - p) * (2 / 3 - tt) * 6 : p;
  };
  return [hue2rgb(h + 1 / 3), hue2rgb(h), hue2rgb(h - 1 / 3)];
}

export function parseCssColorToRgba01(raw: string): RgbaColor01 | null {
  const val = raw.trim();
  const hexM = /^#([0-9a-f]{3,8})$/i.exec(val);
  if (hexM) {
    const rgb = hexToRgb01(hexM[1]);
    if (!rgb) return null;
    const h = hexM[1];
    const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { r: rgb[0], g: rgb[1], b: rgb[2], a };
  }
  const rgbM = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(val);
  if (rgbM) {
    const ar = rgbM[4];
    const a = ar === undefined ? 1 : (ar.endsWith('%') ? parseFloat(ar) / 100 : parseFloat(ar));
    return { r: Number(rgbM[1]) / 255, g: Number(rgbM[2]) / 255, b: Number(rgbM[3]) / 255, a: Math.max(0, Math.min(1, a)) };
  }
  const hslM = /^hsla?\(\s*([\d.]+)(?:deg)?[,\s]+([\d.]+)%[,\s]+([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(val);
  if (hslM) {
    const [r, g, b] = hslToRgb01(Number(hslM[1]), Number(hslM[2]), Number(hslM[3]));
    const ar = hslM[4];
    const a = ar === undefined ? 1 : (ar.endsWith('%') ? parseFloat(ar) / 100 : parseFloat(ar));
    return { r, g, b, a: Math.max(0, Math.min(1, a)) };
  }
  const okM = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?(?:\s*\/\s*([\d.]+%?))?\s*\)$/i.exec(val);
  if (okM) {
    const l = okM[2] === '%' ? Number(okM[1]) / 100 : Number(okM[1]);
    const [r, g, b] = oklchToRgb01(l, Number(okM[3]), Number(okM[4]));
    const ar = okM[5];
    const a = ar === undefined ? 1 : (ar.endsWith('%') ? parseFloat(ar) / 100 : parseFloat(ar));
    return { r, g, b, a: Math.max(0, Math.min(1, a)) };
  }
  return null;
}

export function isBannedPaletteRgb01(r: number, g: number, b: number): string | null {
  const hsl = rgb01ToHsl(r, g, b);
  const ok = rgb01ToOklch(r, g, b);
  if (hsl.delta < 0.055 || ok.c < 0.035 || hsl.lightness < 0.06 || hsl.lightness > 0.96) return null;
  if (ok.h >= 234 && ok.h <= 355 && ok.c >= 0.04) return `banned 234-355deg hue (oklch h=${ok.h.toFixed(1)}deg)`;
  if (hsl.hue >= 234 && hsl.hue <= 355 && hsl.saturation >= 0.2 && hsl.delta >= 0.06) return `banned 234-355deg hue (hsl=${hsl.hue.toFixed(1)}deg)`;
  if (hsl.hue >= 210 && hsl.hue < 234 && hsl.saturation >= 0.45 && hsl.delta >= 0.15) return `banned SaaS blue / blue-* neighbor (hsl=${hsl.hue.toFixed(1)}deg)`;
  if (ok.h >= 185 && ok.h <= 215 && ok.c > 0.14) return `banned neon cyan (h=${ok.h.toFixed(1)}deg, C=${ok.c.toFixed(3)} > 0.14)`;
  if (ok.h >= 115 && ok.h <= 145 && ok.c > 0.14) return `banned electric lime (h=${ok.h.toFixed(1)}deg, C=${ok.c.toFixed(3)} > 0.14)`;
  return null;
}

export function angularHueDistance(h1: number, h2: number): number {
  const d = Math.abs(wrapHue(h1) - wrapHue(h2));
  return d > 180 ? 360 - d : d;
}

export function minimalHueSpan(hues: readonly number[]): number {
  if (hues.length <= 1) return 0;
  const sorted = [...hues].map(wrapHue).sort((a, b) => a - b);
  let maxGap = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    maxGap = Math.max(maxGap, (i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + 360) - sorted[i]);
  }
  return 360 - maxGap;
}

export function inspectGradientCombos(stops: ReadonlyArray<{ r: number; g: number; b: number; raw: string }>): string | null {
  const chromatic = stops.map((s) => ({ ...s, ok: rgb01ToOklch(s.r, s.g, s.b), hsl: rgb01ToHsl(s.r, s.g, s.b) })).filter((s) => s.ok.c >= 0.04);
  for (let i = 0; i < chromatic.length; i += 1) {
    for (let j = i + 1; j < chromatic.length; j += 1) {
      const a = chromatic[i], b = chromatic[j];
      const isOrange = (x: typeof a): boolean => x.ok.h >= 22 && x.ok.h <= 70;
      const isPink = (x: typeof a): boolean => x.hsl.hue >= 320 || x.hsl.hue <= 12;
      if ((isOrange(a) && isPink(b)) || (isOrange(b) && isPink(a))) return `banned orange->pink sunset combo (${a.raw} + ${b.raw})`;
      const isTeal = (x: typeof a): boolean => x.ok.h >= 155 && x.ok.h <= 205;
      const isPurple = (x: typeof a): boolean => x.ok.h >= 234 && x.ok.h <= 335;
      if ((isTeal(a) && isPurple(b)) || (isTeal(b) && isPurple(a))) return `banned teal->purple combo (${a.raw} + ${b.raw})`;
      const isCyan = (x: typeof a): boolean => x.ok.h >= 180 && x.ok.h <= 220;
      const isMagenta = (x: typeof a): boolean => x.ok.h >= 290 && x.ok.h <= 355;
      if ((isCyan(a) && isMagenta(b)) || (isCyan(b) && isMagenta(a))) return `banned cyan->magenta combo (${a.raw} + ${b.raw})`;
      if (angularHueDistance(a.ok.h, b.ok.h) >= 135) return `complementary gradient jump (${a.raw} ${a.ok.h.toFixed(0)}deg vs ${b.raw} ${b.ok.h.toFixed(0)}deg)`;
    }
  }
  return null;
}
