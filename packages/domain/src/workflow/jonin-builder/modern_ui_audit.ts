/**
 * Modern UI/UX audit gate helpers for Jonin Live Browser Monitor.
 * Enforces 4-gradient color system and full glassmorphism across built sites.
 */

export interface ModernUiAuditResult {
  passed: boolean;
  score: string;
  placeholder_images_detected: boolean;
  checks: {
    no_placeholder_images: boolean;
    four_gradient_color_system: boolean;
    glassmorphism_surface: boolean;
    motion_or_scroll_effects: boolean;
    interactive_hero_carousel: boolean;
    modern_navigation: boolean;
  };
  issues: string[];
}

const PLACEHOLDER_IMAGE_RE =
  /(?:picsum\.photos|via\.placeholder\.com|placehold\.co|placekitten\.com|dummyimage\.com)/i;

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] === '(') depth += 1;
    else if (body[i] === ')' && depth > 0) depth -= 1;
    else if (body[i] === ',' && depth === 0) {
      parts.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(body.slice(start).trim());
  return parts.filter(Boolean);
}

/**
 * Verifies a 4-stop / 4-color harmonious gradient palette applied to ambient canvas,
 * mesh, hero, or accent surfaces (rejecting flat single-color or 2-stop stock shells).
 */
export function hasFourGradientColorSystem(combined: string): boolean {
  const hasAllFourVars = [1, 2, 3, 4].every((n) =>
    new RegExp(`--(?:theme-)?grad(?:ient)?-(?:stop-)?${n}\\b`, 'i').test(combined)
  );
  const hasAppliedGradient =
    /(?:(?:linear|radial|conic)-gradient\s*\(|var\(\s*--(?:(?:theme-)?grad(?:ient)?-(?:mesh|ambient|primary)|theme-gradient|theme-4gradient))/i.test(
      combined
    );
  if (hasAllFourVars && hasAppliedGradient) return true;

  const distinctStops = new Set<string>();
  const colorRe =
    /(?:#[0-9a-f]{3,8}(?![0-9a-f])|(?:rgba?|hsla?|oklch|oklab|color-mix)\(|var\(\s*--[a-z0-9_-]+\s*\))/i;
  const gradRe = /(?:linear|radial|conic)-gradient\s*\(/gi;
  let match: RegExpExecArray | null;
  while ((match = gradRe.exec(combined)) !== null) {
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    while (i < combined.length && depth > 0) {
      if (combined[i] === '(') depth += 1;
      else if (combined[i] === ')') depth -= 1;
      i += 1;
    }
    if (depth !== 0) continue;
    const perCallStops = new Set<string>();
    for (const part of splitTopLevelCommas(combined.slice(start, i - 1))) {
      const stripped = part
        .replace(/(?:[\s_]+\d+(?:\.\d+)?(?:%|px|rem|em))+$/i, '')
        .replace(/\s+/g, '')
        .toLowerCase();
      if (!stripped || stripped === 'transparent') continue;
      if (
        !colorRe.test(part) &&
        (!/^[a-z]+$/i.test(stripped) ||
          /^(?:to|circle|ellipse|closest|farthest|at|in)$/i.test(stripped))
      ) {
        continue;
      }
      perCallStops.add(stripped);
      distinctStops.add(stripped);
    }
    if (perCallStops.size >= 4) return true;
  }
  return distinctStops.size >= 4;
}

/**
 * Verifies full glassmorphism: blur + saturate, translucent rgba/alpha surface tokens,
 * 1px luminous hairline borders, and subtle specular inset highlight/inner-glow.
 */
export function hasFullGlassmorphism(combined: string): boolean {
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
  return hasBlurAndSaturate && hasTranslucentSurface && hasHairlineBorder && hasSpecularHighlight;
}

/**
 * Rejects oversized full-screen menu overlays and display-sized (>= 24px / >= 1.5rem) nav links.
 */
export function hasOversizedNavOverlay(combined: string): boolean {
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
 * Audits rendered HTML/CSS/source against Konoha's Modern UI/UX quality contract
 * to reject generic stock scaffolds (e.g. picsum.photos + flat unstyled shells).
 */
export function auditModernFrontendUi(html = '', sourceCode = ''): ModernUiAuditResult {
  const combined = `${String(html || '')}\n${String(sourceCode || '')}`;
  const hasPlaceholderImages = PLACEHOLDER_IMAGE_RE.test(combined);
  const hasFourGradient = hasFourGradientColorSystem(combined);
  const hasGlass = hasFullGlassmorphism(combined);
  const hasMotionOrScroll =
    /(?:prefers-reduced-motion|IntersectionObserver|data-reveal|data-scroll-progress|role=["']progressbar["']|framer-motion|@keyframes|animate-)/i.test(
      combined
    );
  const hasCarousel = /aria-roledescription=["']carousel["']/i.test(combined);
  const oversizedNav = hasOversizedNavOverlay(combined);
  const hasNav =
    /<nav\b/i.test(combined) &&
    /(?:backdrop-blur|command|drawer|pill|glass|rounded-full|aria-label)/i.test(combined) &&
    !oversizedNav;

  const checks = {
    no_placeholder_images: !hasPlaceholderImages,
    four_gradient_color_system: hasFourGradient,
    glassmorphism_surface: hasGlass,
    motion_or_scroll_effects: hasMotionOrScroll,
    interactive_hero_carousel: hasCarousel,
    modern_navigation: hasNav
  };
  const issues: string[] = [];
  if (hasPlaceholderImages) {
    issues.push(
      'Detected generic placeholder image host (picsum.photos / placeholder) — use curated/local brand assets.'
    );
  }
  if (!hasFourGradient) {
    issues.push(
      'Missing 4-gradient color system (requires 4-stop / 4-color harmonious gradient across ambient canvas/mesh/hero/accent surfaces; no flat single-color or 2-stop stock shells).'
    );
  }
  if (!hasGlass) {
    issues.push(
      'Missing Full Glassmorphism surface styling (requires backdrop-filter: blur(...) saturate(...), translucent rgba surface tokens, 1px luminous hairline border, and specular inset inner-glow).'
    );
  }
  if (!hasMotionOrScroll) {
    issues.push(
      'Missing Full Motion Choreography or Modern Scroll Interaction Effects (prefers-reduced-motion / scroll reveal / progress).'
    );
  }
  if (!hasCarousel) {
    issues.push(
      'Missing accessible Interactive Hero Banner Carousel (aria-roledescription="carousel").'
    );
  }
  if (!hasNav) {
    issues.push(
      oversizedNav
        ? 'Detected oversized full-screen or display-font (>= 24px) navigation overlay — use a compact frosted-glass navigation bar or compact popover/command pill (14px-16px nav items, 44px touch targets).'
        : 'Missing Unique Modern Navigation Menu markup (accessible frosted/styled <nav>).'
    );
  }
  const passedCount = Object.values(checks).filter(Boolean).length;
  return {
    passed: issues.length === 0,
    score: `${passedCount}/${Object.keys(checks).length}`,
    placeholder_images_detected: hasPlaceholderImages,
    checks,
    issues
  };
}
