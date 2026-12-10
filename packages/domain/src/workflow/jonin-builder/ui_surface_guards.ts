/**
 * Surface-level 4-gradient OKLCH token & full glassmorphism verification helpers for Jonin UI audit gates.
 */

import {
  hexToRgb01,
  inspectGradientCombos,
  isBannedPaletteRgb01,
  minimalHueSpan,
  parseCssColorToRgba01,
  relativeLuminanceRgb01,
  rgb01ToOklch,
  stripCssAndJsComments,
  wcagContrastRatio,
  type RgbaColor01
} from './ui_audit_cache.js';

export {
  hexToRgb01,
  inspectGradientCombos,
  isBannedPaletteRgb01,
  parseCssColorToRgba01,
  relativeLuminanceRgb01,
  wcagContrastRatio,
  type RgbaColor01
};

export interface FourGradientAuditResult {
  hasAllFourVars: boolean;
  distinctCount: number;
  missingVars: string[];
  hasMeshOrAmbient: boolean;
  hasAppliedGradient: boolean;
  hasScreenBlendWashout: boolean;
  hasPureBgCanvas: boolean;
  paletteViolations: string[];
  passed: boolean;
}

export interface GlassSurfaceAuditResult {
  hasBlurAndSaturate: boolean;
  hasTranslucentSurface: boolean;
  hasHairlineBorder: boolean;
  hasSpecularHighlight: boolean;
  opaqueCard: boolean;
  missingNavGlass: boolean;
  hasVaryingBlur: boolean;
  hasPureGlassTint: boolean;
  hasColoredGlow: boolean;
  hasGlassOnGlass: boolean;
  hasSupportsFallback: boolean;
  contrastFailure: string | null;
  passed: boolean;
}

function normalizeColorToken(raw: string): string {
  return raw.replace(/\s+/g, '').toLowerCase();
}

interface ModeVarMap {
  mode: 'light' | 'dark';
  vars: Map<string, string>;
}

function extractCssVarsByMode(cleaned: string): { light: ModeVarMap; dark: ModeVarMap; all: Map<string, string> } {
  const lightVars = new Map<string, string>();
  const darkVars = new Map<string, string>();
  const allVars = new Map<string, string>();
  const unwrapped = cleaned.replace(
    /@media\s*\([^)]*prefers-color-scheme\s*:\s*dark[^)]*\)\s*\{([\s\S]*?)\}\s*\}/gi,
    (_all, inner: string) => `${inner.replace(/:root\b/gi, '[data-theme="dark"]')} }`
  );
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = ruleRe.exec(unwrapped)) !== null) {
    const sel = (m[1] || '').trim();
    const body = m[2] || '';
    if (!body.includes('--') || sel.startsWith('@')) continue;
    const isExplicitDark = /\[data-theme\s*=\s*["']dark["']\]|\.dark\b|prefers-color-scheme\s*:\s*dark|:root:not\(\[data-theme\s*=\s*["']light["']\]\)/i.test(sel);
    const isExplicitLight = /\[data-theme\s*=\s*["']light["']\]|\.light\b/i.test(sel);
    const target = isExplicitDark && !isExplicitLight ? darkVars : lightVars;
    const declRe = /(--[a-z0-9-]+)\s*:\s*([^;}\n]+)/gi;
    let dm: RegExpExecArray | null;
    while ((dm = declRe.exec(body)) !== null) {
      const k = dm[1].toLowerCase();
      const v = dm[2].trim();
      if (!v) continue;
      if (!target.has(k)) target.set(k, v);
      if (isExplicitDark && isExplicitLight && !darkVars.has(k)) darkVars.set(k, v);
      if (!allVars.has(k)) allVars.set(k, v);
    }
  }
  return {
    light: { mode: 'light', vars: lightVars },
    dark: { mode: 'dark', vars: darkVars },
    all: allVars
  };
}

function resolveCssVar(name: string, modeMap: Map<string, string>, fallbackMap: Map<string, string>, depth = 0): string {
  if (depth > 4) return '';
  const raw = modeMap.get(name) || fallbackMap.get(name) || '';
  const varM = /^var\(\s*(--[a-z0-9-]+)(?:\s*,[^)]+)?\)$/i.exec(raw);
  if (varM) return resolveCssVar(varM[1].toLowerCase(), modeMap, fallbackMap, depth + 1);
  return raw;
}

function validateModeStopSet(
  mode: 'light' | 'dark',
  modeMap: Map<string, string>,
  fallbackMap: Map<string, string>,
  violations: string[]
): void {
  const rawStops: string[] = [];
  for (const n of [1, 2, 3, 4]) {
    const val = resolveCssVar(`--grad-${n}`, modeMap, fallbackMap) || resolveCssVar(`--g${n}`, modeMap, fallbackMap);
    if (!val) return;
    rawStops.push(val);
  }
  const parsed = rawStops.map((raw) => ({ raw, rgba: parseCssColorToRgba01(raw) }));
  if (parsed.some((p) => !p.rgba)) return;
  const rgbaStops = parsed.map((p) => ({ ...(p.rgba as RgbaColor01), raw: p.raw }));

  for (const s of rgbaStops) {
    const banned = isBannedPaletteRgb01(s.r, s.g, s.b);
    if (banned) {
      violations.push(`${mode} stop ${s.raw}: ${banned}`);
      return;
    }
  }
  const combo = inspectGradientCombos(rgbaStops);
  if (combo) {
    violations.push(`${mode} gradient: ${combo}`);
    return;
  }

  const okStops = rgbaStops.map((s) => rgb01ToOklch(s.r, s.g, s.b));
  const maxChroma = mode === 'light' ? 0.132 : 0.102;
  for (let i = 0; i < okStops.length; i += 1) {
    if (okStops[i].c > maxChroma) {
      violations.push(`${mode} stop ${rgbaStops[i].raw} OKLCH chroma ${okStops[i].c.toFixed(3)} exceeds ${mode} max ${mode === 'light' ? '0.13' : '0.10'}`);
      return;
    }
  }
  const chromaticHues = okStops.filter((o) => o.c >= 0.03).map((o) => o.h);
  const span = minimalHueSpan(chromaticHues);
  if (span > 45.5) {
    violations.push(`${mode} stops hue span ${span.toFixed(1)}deg exceeds 45deg analogous family`);
    return;
  }
  const inc = okStops.every((o, i) => i === 0 || o.l - okStops[i - 1].l >= 0.115);
  const dec = okStops.every((o, i) => i === 0 || okStops[i - 1].l - o.l >= 0.115);
  if (!inc && !dec) {
    violations.push(`${mode} stops must have monotonic OKLCH lightness with >=0.12 step gap`);
  }
}

export function inspectFourGradientTokens(combined: string): FourGradientAuditResult {
  const cleaned = stripCssAndJsComments(combined);
  const { light, dark, all } = extractCssVarsByMode(cleaned);
  const missingVars: string[] = [];
  const distinctValues = new Set<string>();
  for (const n of [1, 2, 3, 4]) {
    const val = resolveCssVar(`--grad-${n}`, all, all) || resolveCssVar(`--g${n}`, all, all);
    if (!val) missingVars.push(`--grad-${n}`);
    else distinctValues.add(normalizeColorToken(val));
  }

  const hasAllFourVars = missingVars.length === 0;
  const hasMeshOrAmbient =
    /--grad-(?:mesh|ambient)\s*:\s*[^;}\n]+/i.test(cleaned) ||
    /var\(\s*--grad-(?:mesh|ambient)\s*\)/i.test(cleaned);

  const appliedScope = cleaned.replace(/(?<=^|[;{\s])--[a-z0-9-]+\s*:\s*[^;}\n]+/gi, ' ');
  const hasAppliedGradVar = /var\(\s*--(?:grad-(?:mesh|ambient|[1-4])|g[1-4])\s*\)/i.test(appliedScope);

  let hasMatchedFourStopLiteral = false;
  if (!hasAppliedGradVar && distinctValues.size >= 4) {
    const gradientCallRe = /(?:linear|radial|conic)-gradient\(([^;{}]+)/gi;
    let gm: RegExpExecArray | null;
    while ((gm = gradientCallRe.exec(appliedScope)) !== null) {
      const expr = normalizeColorToken(gm[1] || '');
      let hits = 0;
      for (const stopVal of distinctValues) {
        if (stopVal && expr.includes(stopVal)) hits += 1;
      }
      if (hits >= 4) {
        hasMatchedFourStopLiteral = true;
        break;
      }
    }
  }

  const hasScreenBlendWashout =
    /(?:background-blend-mode\s*:\s*screen\b|\bbg-blend-screen\b)/i.test(cleaned);
  const hasPureBgCanvas =
    /--(?:bg|bg-canvas)\s*:\s*(?:#fff\b|#ffffff\b|#000\b|#000000\b|white\b|black\b|rgb\(\s*(?:255\s*,\s*255\s*,\s*255|0\s*,\s*0\s*,\s*0)\s*\))/i.test(
      cleaned
    );

  const paletteViolations: string[] = [];
  if (light.vars.has('--g1') || light.vars.has('--grad-1')) {
    validateModeStopSet('light', light.vars, all, paletteViolations);
  }
  if (dark.vars.has('--g1') || dark.vars.has('--grad-1')) {
    validateModeStopSet('dark', dark.vars, all, paletteViolations);
  }

  const hasAppliedGradient = hasAppliedGradVar || hasMatchedFourStopLiteral;
  const passed =
    hasAllFourVars &&
    distinctValues.size >= 4 &&
    hasMeshOrAmbient &&
    hasAppliedGradient &&
    !hasScreenBlendWashout &&
    !hasPureBgCanvas &&
    paletteViolations.length === 0;

  return {
    hasAllFourVars,
    distinctCount: distinctValues.size,
    missingVars,
    hasMeshOrAmbient,
    hasAppliedGradient,
    hasScreenBlendWashout,
    hasPureBgCanvas,
    paletteViolations,
    passed
  };
}

const SURFACE_SELECTOR_TOKEN_RE =
  /(?:^|\s|>|\+|~)(article|\.(?:card|inner-card|nested-card|sub-card|stat-card|bento-card|bento-tile|product-card|feature-card|metric-card|content-card|glass-card|glass-panel|glass-surface|spring-card|banner|promo-banner|hero-card|slide-card|kui-slide|popover|menu-popover|nav-popover|nav-menu|nav-capsule|glass-nav|bottom-dock|mobile-dock|dock-bar))\b/gi;

const OPAQUE_TW_BG_RE =
  /\bbg-(?:white|black|zinc-\d+|slate-\d+|gray-\d+|neutral-\d+|stone-\d+|\[(?:var\(--(?:bg-surface|surface|bg-canvas|card-bg)\)|#[0-9a-f]{3,8}|(?:rgb|hsl)\([^)]+\))\])(?!\/)\b/i;

const OPAQUE_INLINE_BG_RE =
  /background(?:-color)?\s*:\s*(?:#[0-9a-f]{3,8}\b|white\b|black\b|var\(--(?:bg-surface|surface|bg-canvas|card-bg)\))/i;

const TRANSLUCENT_BG_RE =
  /(?:rgba\(|hsla\(|(?:rgb|hsl|oklch|oklab|lab|lch)\([^)]+\/|color-mix\([^)]*transparent|gradient\(|--glass-bg|--bg-glass|--surface-glass|--theme-card)/i;

const GLASS_CLASS_OR_INLINE_RE = /(?:\bbackdrop-blur\b|backdrop-filter\s*:\s*blur\()/i;

function extractClassTokens(attrs: string): string[] {
  const m = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const raw = m ? (m[1] || m[2] || '') : '';
  return raw.split(/\s+/).filter(Boolean);
}

function stripSupportsNotBlocks(cleaned: string): string {
  const re = /@supports\s+not\s*\(/gi;
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    out += cleaned.slice(last, m.index);
    const openBrace = cleaned.indexOf('{', m.index);
    if (openBrace < 0) {
      last = m.index;
      break;
    }
    let depth = 1;
    let pos = openBrace + 1;
    while (pos < cleaned.length && depth > 0) {
      if (cleaned[pos] === '{') depth += 1;
      else if (cleaned[pos] === '}') depth -= 1;
      pos += 1;
    }
    last = pos;
    re.lastIndex = pos;
  }
  return out + cleaned.slice(last);
}

function collectCssGlassRules(cleaned: string): {
  glassSelectors: Set<string>;
  hasOpaqueSurfaceCssRule: boolean;
  hasNestedGlassCss: boolean;
} {
  const glassSelectors = new Set<string>();
  let hasOpaqueSurfaceCssRule = false;
  let hasNestedGlassCss = false;
  const activeCss = stripSupportsNotBlocks(cleaned);
  const leafRuleRe = /([^{}]+)\{([^{}]*)\}/g;
  let rm: RegExpExecArray | null;
  while ((rm = leafRuleRe.exec(activeCss)) !== null) {
    const selectorGroup = (rm[1] || '').trim();
    const body = rm[2] || '';
    if (!selectorGroup || selectorGroup.startsWith('@')) continue;

    const matchedKeys: string[] = [];
    for (const part of selectorGroup.split(',')) {
      const s = part.trim();
      if (!s || /:hover\b|:focus\b|:active\b|::/i.test(s)) continue;
      let partHits = 0;
      SURFACE_SELECTOR_TOKEN_RE.lastIndex = 0;
      let sm: RegExpExecArray | null;
      while ((sm = SURFACE_SELECTOR_TOKEN_RE.exec(s)) !== null) {
        matchedKeys.push(sm[1].toLowerCase().replace(/^\./, ''));
        partHits += 1;
      }
      if (partHits >= 2 && /backdrop-filter\s*:\s*blur/i.test(body)) {
        hasNestedGlassCss = true;
      }
    }
    if (matchedKeys.length === 0) continue;

    const hasFlatBg = OPAQUE_INLINE_BG_RE.test(body) && !TRANSLUCENT_BG_RE.test(body);
    const hasGlassFilter =
      /(?:backdrop-filter\s*:[^}]*(?:blur\([^)]+\)[^}]*saturate\(|saturate\([^)]+\)[^}]*blur\([^)]+\))|@apply[^}]*backdrop-blur)/i.test(
        body
      );
    const hasBlurOnly = /backdrop-filter\s*:\s*blur/i.test(body) || /@apply[^}]*backdrop-blur/i.test(body);
    if (hasFlatBg && !hasBlurOnly) {
      hasOpaqueSurfaceCssRule = true;
    } else if (hasGlassFilter && !hasFlatBg) {
      for (const k of matchedKeys) glassSelectors.add(k);
    }
  }
  return { glassSelectors, hasOpaqueSurfaceCssRule, hasNestedGlassCss };
}

export function hasOpaqueFlatCard(combined: string): boolean {
  const cleaned = stripCssAndJsComments(combined);
  const { glassSelectors, hasOpaqueSurfaceCssRule } = collectCssGlassRules(cleaned);
  if (hasOpaqueSurfaceCssRule) return true;

  const surfaceTagRe =
    /<(article|motion\.article|div|section|li|a|aside|nav|header|Motion)\b([^>]*)>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = surfaceTagRe.exec(cleaned)) !== null) {
    const tagName = tagMatch[1].toLowerCase();
    const attrs = tagMatch[2] || '';
    const classes = extractClassTokens(attrs);
    const isArticle =
      tagName === 'article' ||
      tagName === 'motion.article' ||
      (tagName === 'motion' && /\bas\s*=\s*["']article["']/i.test(attrs));
    const isCardOrSurface =
      isArticle ||
      classes.some((c) =>
        /^(?:card|inner-card|nested-card|sub-card|stat-card|bento-card|bento-tile|product-card|feature-card|metric-card|content-card|glass-card|spring-card|promo-banner|popover|menu-popover|nav-popover|slide-card|kui-slide)$/i.test(
          c
        )
      );
    const isMenuOrDock =
      tagName === 'nav' ||
      /\bdata-bottom-dock\b/i.test(attrs) ||
      classes.some((c) => /^(?:bottom-dock|mobile-dock|dock-bar|nav-menu|nav-capsule|glass-nav)$/i.test(c));

    if (!isCardOrSurface && !isMenuOrDock && !OPAQUE_TW_BG_RE.test(attrs)) continue;

    const hasInlineGlass = GLASS_CLASS_OR_INLINE_RE.test(attrs);
    const hasTranslucentTw = /\bbg-[^/\s]+\/[1-9]\d?\b/i.test(attrs);
    if (OPAQUE_TW_BG_RE.test(attrs) && !(hasInlineGlass && hasTranslucentTw)) return true;
    if (OPAQUE_INLINE_BG_RE.test(attrs) && !hasInlineGlass) return true;

    if (isCardOrSurface) {
      const coveredByOwnCssClass =
        (isArticle && glassSelectors.has('article')) ||
        classes.some((c) => glassSelectors.has(c.toLowerCase()));
      if (!hasInlineGlass && !coveredByOwnCssClass) return true;
    }
  }

  return false;
}

function detectVaryingBlur(cleaned: string): boolean {
  const withoutSupportsHeader = stripSupportsNotBlocks(cleaned).replace(/@supports\s*\([^)]*(?:\([^)]*\)[^)]*)*\)/gi, '@supports');
  const radii = new Set<string>();
  const blurRe = /backdrop-filter\s*:\s*[^;}]*\bblur\(\s*([^)]+)\s*\)/gi;
  let bm: RegExpExecArray | null;
  while ((bm = blurRe.exec(withoutSupportsHeader)) !== null) {
    const val = bm[1].trim().toLowerCase();
    if (/^var\(\s*--glass-blur/.test(val)) {
      radii.add('token:--glass-blur');
      continue;
    }
    if (val === '18px') return true;
    radii.add(val);
  }
  const twBlurRe = /\bbackdrop-blur(?:-(xs|sm|md|lg|xl|2xl|3xl|\[[^\]]+\]))?\b/gi;
  let tm: RegExpExecArray | null;
  while ((tm = twBlurRe.exec(withoutSupportsHeader)) !== null) {
    radii.add(`tw:${(tm[1] || 'default').toLowerCase()}`);
  }
  return radii.size > 1;
}

function detectPureGlassTint(cleaned: string): boolean {
  const glassDeclRe = /(?:--glass-bg|--bg-glass|--surface-glass)\s*:\s*([^;}\n]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = glassDeclRe.exec(cleaned)) !== null) {
    const val = m[1];
    if (/(?:rgba?\(\s*255[\s,]+255[\s,]+255|rgba?\(\s*0[\s,]+0[\s,]+0)\b/i.test(val)) {
      return true;
    }
  }
  return false;
}

function detectColoredGlow(cleaned: string): boolean {
  if (/\b(?:shadow|drop-shadow)-\[0_0_[^[\]]+\]|\bshadow-(?:cyan|lime|purple|violet|indigo|fuchsia|pink|blue|rose)-\d+/i.test(cleaned)) {
    return true;
  }
  const shadowRe = /(?:box-shadow|filter)\s*:\s*([^;}\n]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = shadowRe.exec(cleaned)) !== null) {
    const decl = m[1];
    if (/var\(--glass-specular\)/i.test(decl)) continue;
    for (const layer of decl.split(/,(?![^()]*\))/)) {
      if (/\binset\b/i.test(layer)) continue;
      const isZeroOffsetGlow = /(?:^|\s)0(?:px)?\s+0(?:px)?\s+(?:[1-9]\d|[89])px\b|drop-shadow\(\s*0(?:px)?\s+0(?:px)?\s+[1-9]\d*px/i.test(layer);
      if (!isZeroOffsetGlow) continue;
      const colorMatch = /(#[0-9a-f]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\)|oklch\([^)]+\))/i.exec(layer);
      if (!colorMatch) continue;
      const parsed = parseCssColorToRgba01(colorMatch[1]);
      if (parsed && rgb01ToOklch(parsed.r, parsed.g, parsed.b).c >= 0.065) {
        return true;
      }
    }
  }
  return false;
}

function detectGlassOnGlassMarkup(cleaned: string, glassSelectors: Set<string>): boolean {
  const glassCardClasses = new Set<string>([
    'glass-card', 'glass-panel', 'glass-surface', 'card', 'inner-card', 'nested-card',
    'bento-card', 'bento-tile', 'product-card', 'feature-card', 'metric-card', 'content-card', 'spring-card',
    ...glassSelectors
  ]);
  const isGlassElement = (tagName: string, attrs: string): boolean => {
    const t = tagName.toLowerCase();
    if (t === 'article' || t === 'motion.article' || (t === 'motion' && /\bas\s*=\s*["']article["']/i.test(attrs))) {
      return true;
    }
    if (t === 'nav' || t === 'header') return false;
    const classes = extractClassTokens(attrs);
    return GLASS_CLASS_OR_INLINE_RE.test(attrs) || classes.some((c) => glassCardClasses.has(c.toLowerCase()));
  };

  const openRe = /<(article|motion\.article|div|section|aside|Motion)\b([^>]*)>/gi;
  let om: RegExpExecArray | null;
  while ((om = openRe.exec(cleaned)) !== null) {
    const tag = om[1];
    const attrs = om[2] || '';
    if (!isGlassElement(tag, attrs)) continue;
    const bodyStart = om.index + om[0].length;
    const limitEnd = Math.min(cleaned.length, bodyStart + 12000);
    const tokenRe = new RegExp(`<(\\/)?${tag.replace('.', '\\.')}\\b`, 'gi');
    tokenRe.lastIndex = bodyStart;
    let depth = 1;
    let closeIdx = limitEnd;
    let tok: RegExpExecArray | null;
    while ((tok = tokenRe.exec(cleaned)) !== null && tok.index < limitEnd) {
      depth += tok[1] ? -1 : 1;
      if (depth === 0) {
        closeIdx = tok.index;
        break;
      }
    }
    const inner = cleaned.slice(bodyStart, closeIdx);
    const childRe = /<(article|motion\.article|div|section|aside|Motion)\b([^>]*)>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = childRe.exec(inner)) !== null) {
      if (isGlassElement(cm[1], cm[2] || '')) return true;
    }
  }
  return false;
}

function evaluateModeGlassContrast(
  mode: 'light' | 'dark',
  modeMap: Map<string, string>,
  fallbackMap: Map<string, string>
): string | null {
  const glassRaw =
    resolveCssVar('--glass-bg', modeMap, fallbackMap) ||
    resolveCssVar('--bg-glass', modeMap, fallbackMap) ||
    resolveCssVar('--surface-glass', modeMap, fallbackMap);
  const textRaw =
    resolveCssVar('--text', modeMap, fallbackMap) ||
    resolveCssVar('--text-primary', modeMap, fallbackMap) ||
    resolveCssVar('--ink', modeMap, fallbackMap) ||
    resolveCssVar('--fg-primary', modeMap, fallbackMap);
  if (!glassRaw || !textRaw) return null;
  const glassRgba = parseCssColorToRgba01(glassRaw);
  const textRgba = parseCssColorToRgba01(textRaw);
  if (!glassRgba || !textRgba) return null;

  const stops: Array<{ raw: string; rgba: RgbaColor01 }> = [];
  for (const n of [1, 2, 3, 4]) {
    const raw = resolveCssVar(`--grad-${n}`, modeMap, fallbackMap) || resolveCssVar(`--g${n}`, modeMap, fallbackMap);
    if (!raw) continue;
    const rgba = parseCssColorToRgba01(raw);
    if (rgba) stops.push({ raw, rgba });
  }
  if (stops.length === 0) return null;

  const textLum = relativeLuminanceRgb01(textRgba.r, textRgba.g, textRgba.b);
  let worstRatio = Infinity;
  let worstStop = '';
  for (const s of stops) {
    const a = glassRgba.a;
    const outR = a * glassRgba.r + (1 - a) * s.rgba.r;
    const outG = a * glassRgba.g + (1 - a) * s.rgba.g;
    const outB = a * glassRgba.b + (1 - a) * s.rgba.b;
    const bgLum = relativeLuminanceRgb01(outR, outG, outB);
    const ratio = wcagContrastRatio(textLum, bgLum);
    if (ratio < worstRatio) {
      worstRatio = ratio;
      worstStop = s.raw;
    }
  }
  if (worstRatio < 4.5) {
    return `${mode} glass text contrast ${worstRatio.toFixed(2)}:1 over worst-case stop ${worstStop} < WCAG AA 4.5:1`;
  }
  return null;
}

function detectSupportsFallback(cleaned: string): boolean {
  const supportsRe = /@supports\s+not\s*\(\s*(?:\(\s*)?(?:-webkit-)?backdrop-filter\s*:\s*blur\([^)]+\)\s*(?:\)\s*)?\)\s*\{/gi;
  let m: RegExpExecArray | null;
  while ((m = supportsRe.exec(cleaned)) !== null) {
    const start = m.index + m[0].length;
    let depth = 1;
    let end = start;
    while (end < cleaned.length && depth > 0) {
      if (cleaned[end] === '{') depth += 1;
      else if (cleaned[end] === '}') depth -= 1;
      end += 1;
    }
    const body = cleaned.slice(start, Math.max(start, end - 1)).trim();
    if (/background(?:-color)?\s*:/i.test(body)) return true;
  }
  return false;
}

export function inspectGlassSurfaceCompliance(combined: string): GlassSurfaceAuditResult {
  const cleaned = stripCssAndJsComments(combined);
  const hasBlurAndSaturate =
    /(?:backdrop-filter\s*:[^;}]*blur\([^)]+\)[^;}]*saturate\([^)]+\)|backdrop-filter\s*:[^;}]*saturate\([^)]+\)[^;}]*blur\([^)]+\)|backdrop-blur(?:-[a-z0-9[\]]+)?[^\n"']*backdrop-saturate|backdrop-saturate(?:-[a-z0-9[\]]+)?[^\n"']*backdrop-blur)/i.test(
      cleaned
    );
  const hasTranslucentSurface =
    /(?:rgba\([^)]+,\s*0?\.\d+\)|hsla\([^)]+,\s*0?\.\d+\)|(?:rgb|hsl|oklch|oklab|lab|lch)\([^)]+\/\s*(?:0?\.\d+|[1-9]\d?%)\s*\)|color-mix\([^)]*transparent|bg-(?:white|black|slate|zinc|neutral|stone|gray|[a-z]+-\d+|\[[^\]]+\])\/[1-9]\d?\b)/i.test(
      cleaned
    );
  const hasHairlineBorder =
    /(?:1px\s+solid\s+(?:rgba\(|hsla\(|color-mix\(|var\(--(?:border-hairline|theme-border|glass-border)|#)|border-color\s*:[^;}]*(?:rgba\(|hsla\(|color-mix\(|var\(--(?:border-hairline|theme-border|glass-border))|\bborder\b[^\n"']*border-(?:white|black|slate|zinc|neutral|\[var\(--(?:border-hairline|glass-border)\)\]|\[[^\]]+\])(?:\/[0-9]+)?|border-(?:white|black|slate|zinc|neutral|\[var\(--(?:border-hairline|glass-border)\)\]|\[[^\]]+\])(?:\/[0-9]+)?[^\n"']*\bborder\b)/i.test(
      cleaned
    );
  const hasSpecularHighlight =
    /(?:box-shadow\s*:[^;}]*(?:inset\b|var\(--glass-(?:specular|highlight)\))|inset\s+0\s+[0-9.]+px|--glass-(?:specular|highlight)|shadow-\[inset_)/i.test(
      cleaned
    );

  const opaqueCard = hasOpaqueFlatCard(cleaned);
  const { glassSelectors, hasNestedGlassCss } = collectCssGlassRules(cleaned);
  const navTags = cleaned.match(/<nav\b([^>]*)>/gi) || [];
  let missingNavGlass = false;
  if (navTags.length > 0) {
    const anyNavHasGlass = navTags.some((tag) => {
      if (GLASS_CLASS_OR_INLINE_RE.test(tag)) return true;
      return extractClassTokens(tag).some((c) => glassSelectors.has(c.toLowerCase()));
    });
    const navChromeHasGlass =
      glassSelectors.has('nav-capsule') ||
      glassSelectors.has('glass-nav') ||
      glassSelectors.has('bottom-dock') ||
      /\.nav-capsule\b[^}]*backdrop-filter\s*:\s*blur/i.test(cleaned);
    missingNavGlass = !anyNavHasGlass && !navChromeHasGlass;
  }

  const hasVaryingBlur = detectVaryingBlur(cleaned);
  const hasPureGlassTint = detectPureGlassTint(cleaned);
  const hasColoredGlow = detectColoredGlow(cleaned);
  const hasGlassOnGlass = hasNestedGlassCss || detectGlassOnGlassMarkup(cleaned, glassSelectors);
  const hasSupportsFallback = detectSupportsFallback(cleaned);

  const { light, dark, all } = extractCssVarsByMode(cleaned);
  const contrastFailure =
    evaluateModeGlassContrast('light', light.vars, all) ||
    evaluateModeGlassContrast('dark', dark.vars, all);

  const passed =
    hasBlurAndSaturate &&
    hasTranslucentSurface &&
    hasHairlineBorder &&
    hasSpecularHighlight &&
    !opaqueCard &&
    !missingNavGlass &&
    !hasVaryingBlur &&
    !hasPureGlassTint &&
    !hasColoredGlow &&
    !hasGlassOnGlass &&
    hasSupportsFallback &&
    !contrastFailure;

  return {
    hasBlurAndSaturate,
    hasTranslucentSurface,
    hasHairlineBorder,
    hasSpecularHighlight,
    opaqueCard,
    missingNavGlass,
    hasVaryingBlur,
    hasPureGlassTint,
    hasColoredGlow,
    hasGlassOnGlass,
    hasSupportsFallback,
    contrastFailure,
    passed
  };
}
