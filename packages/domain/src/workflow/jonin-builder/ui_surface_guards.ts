/**
 * Surface-level 4-gradient token & full glassmorphism verification helpers for Jonin UI audit gates.
 */

export interface FourGradientAuditResult {
  hasAllFourVars: boolean;
  distinctCount: number;
  missingVars: string[];
  hasMeshOrAmbient: boolean;
  hasAppliedGradient: boolean;
  hasScreenBlendWashout: boolean;
  passed: boolean;
}

export interface GlassSurfaceAuditResult {
  hasBlurAndSaturate: boolean;
  hasTranslucentSurface: boolean;
  hasHairlineBorder: boolean;
  hasSpecularHighlight: boolean;
  opaqueCard: boolean;
  missingNavGlass: boolean;
  passed: boolean;
}

function stripCssAndJsComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(^|[\s;{}()])\/\/[^\n]*/gm, '$1');
}

function normalizeColorToken(raw: string): string {
  return raw.replace(/\s+/g, '').toLowerCase();
}

export function inspectFourGradientTokens(combined: string): FourGradientAuditResult {
  const cleaned = stripCssAndJsComments(combined);
  const missingVars: string[] = [];
  const distinctValues = new Set<string>();
  for (const n of [1, 2, 3, 4]) {
    const varRe = new RegExp(`--grad-${n}\\s*:\\s*([^;}\\n]+)`, 'gi');
    let m: RegExpExecArray | null;
    let foundValue = '';
    while ((m = varRe.exec(cleaned)) !== null) {
      const val = (m[1] || '').trim();
      if (val) {
        foundValue = val;
        break;
      }
    }
    if (!foundValue) missingVars.push(`--grad-${n}`);
    else distinctValues.add(normalizeColorToken(foundValue));
  }

  const hasAllFourVars = missingVars.length === 0;
  const hasMeshOrAmbient =
    /--grad-(?:mesh|ambient)\s*:\s*[^;}\n]+/i.test(cleaned) ||
    /var\(\s*--grad-(?:mesh|ambient)\s*\)/i.test(cleaned);

  // Strip custom property declarations so `--grad-mesh: linear-gradient(..., var(--grad-1))`
  // cannot count as applying the gradient onto a real UI surface.
  const appliedScope = cleaned.replace(/(?:^|[;{\s])--[a-z0-9-]+\s*:\s*[^;}\n]+;?/gi, ' ');
  const hasAppliedGradVar = /var\(\s*--grad-(?:mesh|ambient|[1-4])\s*\)/i.test(appliedScope);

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
  const hasAppliedGradient = hasAppliedGradVar || hasMatchedFourStopLiteral;
  const passed =
    hasAllFourVars &&
    distinctValues.size >= 4 &&
    hasMeshOrAmbient &&
    hasAppliedGradient &&
    !hasScreenBlendWashout;

  return {
    hasAllFourVars,
    distinctCount: distinctValues.size,
    missingVars,
    hasMeshOrAmbient,
    hasAppliedGradient,
    hasScreenBlendWashout,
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
  /(?:rgba\(|hsla\(|(?:rgb|hsl|oklch|oklab|lab|lch)\([^)]+\/|color-mix\([^)]*transparent|gradient\(|--bg-glass|--surface-glass|--theme-card)/i;

const GLASS_CLASS_OR_INLINE_RE =
  /(?:\bbackdrop-blur\b|backdrop-filter\s*:\s*blur\()/i;

function extractClassTokens(attrs: string): string[] {
  const m = /\bclass(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  const raw = m ? (m[1] || m[2] || '') : '';
  return raw.split(/\s+/).filter(Boolean);
}

function collectCssGlassRules(cleaned: string): {
  glassSelectors: Set<string>;
  hasOpaqueSurfaceCssRule: boolean;
} {
  const glassSelectors = new Set<string>();
  let hasOpaqueSurfaceCssRule = false;
  const leafRuleRe = /([^{}]+)\{([^{}]*)\}/g;
  let rm: RegExpExecArray | null;
  while ((rm = leafRuleRe.exec(cleaned)) !== null) {
    const selectorGroup = (rm[1] || '').trim();
    const body = rm[2] || '';
    if (!selectorGroup || selectorGroup.startsWith('@')) continue;

    const matchedKeys: string[] = [];
    for (const part of selectorGroup.split(',')) {
      const s = part.trim();
      if (!s || /:hover\b|:focus\b|:active\b|::/i.test(s)) continue;
      SURFACE_SELECTOR_TOKEN_RE.lastIndex = 0;
      let sm: RegExpExecArray | null;
      while ((sm = SURFACE_SELECTOR_TOKEN_RE.exec(s)) !== null) {
        matchedKeys.push(sm[1].toLowerCase().replace(/^\./, ''));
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
  return { glassSelectors, hasOpaqueSurfaceCssRule };
}

export function hasOpaqueFlatCard(combined: string): boolean {
  const cleaned = stripCssAndJsComments(combined);
  const { glassSelectors, hasOpaqueSurfaceCssRule } = collectCssGlassRules(cleaned);
  if (hasOpaqueSurfaceCssRule) return true;

  // Reject any explicit card, banner, popover, menu, or dock tag with flat opaque bg classes/styles.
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
    /(?:1px\s+solid\s+(?:rgba\(|hsla\(|color-mix\(|var\(--(?:border-hairline|theme-border|glass-border)|#)|border-color\s*:[^;}]*(?:rgba\(|hsla\(|color-mix\(|var\(--(?:border-hairline|theme-border|glass-border))|\bborder\b[^\n"']*border-(?:white|black|slate|zinc|neutral|\[var\(--border-hairline\)\]|\[[^\]]+\])(?:\/[0-9]+)?|border-(?:white|black|slate|zinc|neutral|\[var\(--border-hairline\)\]|\[[^\]]+\])(?:\/[0-9]+)?[^\n"']*\bborder\b)/i.test(
      cleaned
    );
  const hasSpecularHighlight =
    /(?:box-shadow\s*:[^;}]*(?:inset\b|var\(--glass-specular\))|inset\s+0\s+[0-9.]+px|--glass-specular|shadow-\[inset_)/i.test(
      cleaned
    );

  const opaqueCard = hasOpaqueFlatCard(cleaned);
  const { glassSelectors } = collectCssGlassRules(cleaned);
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

  const passed =
    hasBlurAndSaturate &&
    hasTranslucentSurface &&
    hasHairlineBorder &&
    hasSpecularHighlight &&
    !opaqueCard &&
    !missingNavGlass;

  return {
    hasBlurAndSaturate,
    hasTranslucentSurface,
    hasHairlineBorder,
    hasSpecularHighlight,
    opaqueCard,
    missingNavGlass,
    passed
  };
}
