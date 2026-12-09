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
      : findPreferredLocation(files, CSS_EXTS, /purple|violet|indigo|fuchsia|--grad-/i);
    pushDetail(
      'no_purple',
      ctx.noPurple.pattern || 'purple/violet/indigo',
      ctx.noPurple.reason || 'Purple/violet/indigo/fuchsia colors are strictly prohibited across all 4 frameworks; use curated non-purple tokens',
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
      const loc = findPreferredLocation(files, CSS_EXTS, /--grad-[1-4]\s*:|:root/i);
      const pattern = !ctx.grad.hasAllFourVars
        ? ctx.grad.missingVars.join(', ')
        : (ctx.grad.distinctCount < 4 ? '--grad-1..--grad-4 (4 distinct colors)' : (!ctx.grad.hasAppliedGradient ? 'var(--grad-mesh) / var(--grad-ambient)' : '--grad-mesh / --grad-ambient'));
      pushDetail('grad_tokens', pattern, 'Declare 4 distinct --grad-1..--grad-4 tokens + --grad-mesh/--grad-ambient and apply var(--grad-*) on ambient/hero/card surfaces', loc);
    }
  }

  if (isBlocking('glassmorphism') && !ctx.glassOk) {
    const match = ctx.opaqueCard ? findMatchLocation(files, OPAQUE_CARD_LOC_RE) : null;
    const loc = match
      ? { file: match.file, line: match.line }
      : findPreferredLocation(files, CSS_EXTS, ctx.missingNavGlass ? /<nav\b|\.glass-nav|\.nav-capsule/i : /\.(?:card|glass-card|bento-tile|product-card)\b/i);
    const pattern = match ? match.snippet : (ctx.missingNavGlass ? '<nav> missing glassmorphism' : 'backdrop-filter: blur(...) saturate(...) + rgba + 1px hairline border + inset 0 1px 0');
    const expected = ctx.missingNavGlass
      ? 'Desktop nav, popovers, and mobile bottom dock must apply frosted-glass backdrop-filter: blur(18px) saturate(180%), translucent rgba, 1px hairline border, and inset 0 1px 0 specular glow'
      : 'All cards (including nested/inner), banners, carousels, and menus must use backdrop-filter: blur(...) saturate(...), translucent rgba surface, 1px hairline border, and inset 0 1px 0 specular glow (no bg-white/bg-[var(--bg-surface)])';
    pushDetail('glassmorphism', pattern, expected, loc);
  }

  if (isBlocking('framer_motion') && ctx.hasMotionOrScroll === false) {
    const loc = findPreferredLocation(files, MARKUP_EXTS, /:hover\s*\{[^}]*transform|nav-pill|bottom-dock|data-bottom-dock|motion\/react|motion-v|svelte\/motion|@keyframes|data-reveal/i);
    pushDetail(
      'framer_motion',
      'motion/react | motion-v | svelte/motion | motion (spring + stagger/AnimatePresence/layoutId + scroll)',
      ctx.motionReason || 'Implement full Framer Motion / Motion choreography across cards, banners, carousels, scroll timelines, and menu/dock effects (CSS transitions/@keyframes alone are rejected)',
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
