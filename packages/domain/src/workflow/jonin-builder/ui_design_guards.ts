import type { CollectedUiFile } from './ui_audit_cache.js';
import {
  hexToRgb01,
  inspectGradientCombos,
  isBannedPaletteRgb01,
  parseCssColorToRgba01,
  type RgbaColor01
} from './ui_surface_guards.js';

export interface PurpleViolation {
  pattern: string;
  reason: string;
  file?: string;
  line?: number;
}

export interface HeroBannerCheckResult {
  ok: boolean;
  hasHeroImage: boolean;
  hasSvgPlaceholderHero: boolean;
  hasBoxedNarrowHero: boolean;
  heroLayoutMode?: 'carousel' | 'creative-hero';
  reason?: string;
}

export interface MotionChoreographyCheckResult {
  ok: boolean;
  hasMotionLibrary: boolean;
  pillarCount: number;
  cssOnlyDetected: boolean;
  missingScrollChoreography?: boolean;
  reason?: string;
}

export interface SurfaceMotionCoverageResult {
  ok: boolean;
  cardsCovered: boolean;
  bannersCovered: boolean;
  carouselsCovered: boolean;
  scrollCovered: boolean;
  menusCovered: boolean;
  missingSurfaces: string[];
  cssOnlySurfaces: string[];
}

const TW_PURPLE_CLASS_RE =
  /\b(?:bg|text|border|from|via|to|ring|stroke|fill|accent|decoration|shadow|outline)-(?:purple|violet|indigo|fuchsia|pink|blue|lime)(?:-\d+|\/\d+|(?![a-z-]))|\b(?:bg|text|border|from|via|to|ring|stroke|fill|accent|decoration|shadow|outline)-cyan-(?:300|400|500|600)(?:\/\d+)?\b/i;
const TW_ARB_COLOR_RE =
  /(?:bg|text|border|from|via|to|ring|fill|stroke|shadow)-\[#([0-9a-f]{3,8})\]/gi;
const NAMED_PURPLE_RE =
  /\b(?:purple|rebeccapurple|mediumpurple|indigo|violet|blueviolet|darkviolet|fuchsia|magenta|darkmagenta|orchid|mediumorchid|darkorchid|plum|lavender|thistle|lilac|periwinkle|hotpink|deeppink|royalblue|lime|chartreuse|greenyellow|lawngreen|springgreen)\b/i;
const CSS_COLOR_DECL_RE =
  /(?:--[a-z0-9-]+|color|background(?:-color|-image)?|border(?:-[a-z-]+)?|outline(?:-color)?|fill|stroke|stop-color|box-shadow|text-shadow)\s*:\s*([^;}\n`]+)/gi;
const ATTR_COLOR_DECL_RE =
  /(?:\bfill|\bstroke|\bstop-color|\bcolor|\bbackground|\bbackgroundColor|\bborderColor|\baccent|\bthemeColor)\s*[:=]\s*["']([^"']+)["']/gi;
const INLINE_STYLE_ATTR_RE = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\{([^}]*)\}\})/gi;
const THREE_HEX_COLOR_RE =
  /(?:THREE\.(?:Color|PointLight|DirectionalLight|SpotLight)\s*\([^)]*|color\s*:\s*)0x([0-9a-f]{6})\b/gi;

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(^|[\s;{}()])\/\/[^\n]*/gm, '$1');
}

export { hexToRgb01 };

export function isPurpleRgb01(r: number, g: number, b: number): boolean {
  return isBannedPaletteRgb01(r, g, b) !== null;
}

function inspectColorValueString(raw: string): string | null {
  const named = NAMED_PURPLE_RE.exec(raw);
  if (named) return named[0];

  const tokenRe = /(#[0-9a-f]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)|oklch\([^)]+\))/gi;
  const parsedStops: Array<{ r: number; g: number; b: number; raw: string }> = [];
  let tm: RegExpExecArray | null;
  while ((tm = tokenRe.exec(raw)) !== null) {
    const parsed: RgbaColor01 | null = parseCssColorToRgba01(tm[1]);
    if (!parsed) continue;
    if (isBannedPaletteRgb01(parsed.r, parsed.g, parsed.b)) return tm[1];
    parsedStops.push({ r: parsed.r, g: parsed.g, b: parsed.b, raw: tm[1] });
  }
  if (/(?:linear|radial|conic)-gradient\(/i.test(raw) && parsedStops.length >= 2) {
    const combo = inspectGradientCombos(parsedStops);
    if (combo) return combo;
  }
  return null;
}

function findFirstPurpleInText(text: string): PurpleViolation | null {
  const cleaned = stripComments(text);

  const tw = TW_PURPLE_CLASS_RE.exec(cleaned);
  if (tw) {
    return { pattern: tw[0], reason: `Banned Tailwind purple/indigo/violet class: ${tw[0]}` };
  }

  TW_ARB_COLOR_RE.lastIndex = 0;
  let am: RegExpExecArray | null;
  while ((am = TW_ARB_COLOR_RE.exec(cleaned)) !== null) {
    const rgb = hexToRgb01(am[1]);
    if (rgb && isPurpleRgb01(rgb[0], rgb[1], rgb[2])) {
      return { pattern: am[0], reason: `Banned arbitrary purple/indigo/violet Tailwind color: ${am[0]}` };
    }
  }

  CSS_COLOR_DECL_RE.lastIndex = 0;
  let cm: RegExpExecArray | null;
  while ((cm = CSS_COLOR_DECL_RE.exec(cleaned)) !== null) {
    const hit = inspectColorValueString(cm[1]);
    if (hit) {
      return { pattern: hit, reason: `Banned purple/indigo/violet color token (${hit})` };
    }
  }

  ATTR_COLOR_DECL_RE.lastIndex = 0;
  let km: RegExpExecArray | null;
  while ((km = ATTR_COLOR_DECL_RE.exec(cleaned)) !== null) {
    const hit = inspectColorValueString(km[1]);
    if (hit) {
      return { pattern: hit, reason: `Banned purple/indigo/violet color attribute (${hit})` };
    }
  }

  INLINE_STYLE_ATTR_RE.lastIndex = 0;
  let im: RegExpExecArray | null;
  while ((im = INLINE_STYLE_ATTR_RE.exec(cleaned)) !== null) {
    const body = im[1] || im[2] || im[3] || '';
    const hit = inspectColorValueString(body);
    if (hit) {
      return { pattern: hit, reason: `Banned purple/indigo/violet inline style (${hit})` };
    }
  }

  THREE_HEX_COLOR_RE.lastIndex = 0;
  let tm: RegExpExecArray | null;
  while ((tm = THREE_HEX_COLOR_RE.exec(cleaned)) !== null) {
    const rgb = hexToRgb01(tm[1]);
    if (rgb && isPurpleRgb01(rgb[0], rgb[1], rgb[2])) {
      return { pattern: `0x${tm[1]}`, reason: `Banned purple/indigo/violet 3D color literal (0x${tm[1]})` };
    }
  }

  return null;
}

export function inspectNoPurpleColors(
  combined: string,
  files?: readonly CollectedUiFile[]
): { ok: boolean; violation?: PurpleViolation } {
  if (files && files.length > 0) {
    for (const f of files) {
      const hit = findFirstPurpleInText(f.content);
      if (hit) {
        const idx = f.content.indexOf(hit.pattern);
        let line = 1;
        if (idx > 0) {
          for (let i = 0; i < idx; i += 1) {
            if (f.content.charCodeAt(i) === 10) line += 1;
          }
        }
        return { ok: false, violation: { ...hit, file: f.relPath, line } };
      }
    }
    return { ok: true };
  }
  const hit = findFirstPurpleInText(combined);
  return hit ? { ok: false, violation: hit } : { ok: true };
}

interface HeroSegment {
  tagAttrs: string;
  inner: string;
}

function captureMatchedTagSegments(combined: string, attrRe: RegExp): HeroSegment[] {
  const segments: HeroSegment[] = [];
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(combined)) !== null) {
    const openIdx = combined.lastIndexOf('<', match.index);
    if (openIdx < 0) continue;
    const tagMatch = /^<([a-z0-9-]+)\b([^>]*)>/i.exec(combined.slice(openIdx, openIdx + 2000));
    if (!tagMatch) continue;
    const tagName = tagMatch[1].toLowerCase();
    const tagAttrs = tagMatch[2] || '';
    const bodyStart = openIdx + tagMatch[0].length;
    const limitEnd = Math.min(combined.length, bodyStart + 25000);
    const tagTokenRe = new RegExp(`<(\\/)?${tagName}\\b`, 'gi');
    tagTokenRe.lastIndex = bodyStart;
    let depth = 1;
    let closeIdx = limitEnd;
    let token: RegExpExecArray | null;
    while ((token = tagTokenRe.exec(combined)) !== null && token.index < limitEnd) {
      depth += token[1] ? -1 : 1;
      if (depth === 0) {
        closeIdx = token.index;
        break;
      }
    }
    segments.push({ tagAttrs, inner: combined.slice(bodyStart, closeIdx) });
  }
  return segments;
}

function extractCarouselSegments(combined: string): HeroSegment[] {
  return captureMatchedTagSegments(combined, /aria-roledescription\s*=\s*["']carousel["']/gi);
}

function extractCreativeHeroSegments(combined: string): HeroSegment[] {
  const explicit = captureMatchedTagSegments(combined, /data-hero-layout\s*=\s*["'][^"']+["']/gi);
  if (explicit.length > 0) return explicit;
  const fallback = captureMatchedTagSegments(combined, /<section\b([^>]*)>/gi);
  return fallback.filter(
    (seg) =>
      /\b(?:hero|hero-stage|hero-banner|hero-3d)\b/i.test(seg.tagAttrs) ||
      (/\b(?:w-full|w-screen)\b/i.test(seg.tagAttrs) && /<h1\b/i.test(seg.inner))
  );
}

function isNarrowCssLength(rawValue: string): boolean {
  const val = rawValue.trim().toLowerCase();
  if (!val || val === 'none' || val === 'full' || val === 'screen' || val === 'auto') return false;
  if (/^\d+(?:\.\d+)?$/.test(val)) return Number(val) < 1200;
  const pxMatch = /^(\d+(?:\.\d+)?)px$/.exec(val);
  if (pxMatch) return Number(pxMatch[1]) < 1200;
  const remMatch = /^(\d+(?:\.\d+)?)(?:rem|em)$/.exec(val);
  if (remMatch) return Number(remMatch[1]) * 16 < 1200;
  const relMatch = /^(\d+(?:\.\d+)?)(?:%|vw|dvw)$/.exec(val);
  if (relMatch) return Number(relMatch[1]) < 95;
  return true;
}

function hasNarrowHeroSizing(tagAttrs: string, heroCssBlocks: readonly string[]): boolean {
  if (/\b(?:max-w-(?:xs|sm|md|lg|xl|2xl|3xl|4xl|5xl|6xl|7xl|screen-md|screen-lg)|container)\b/i.test(tagAttrs)) {
    return true;
  }
  const arbClassRe = /(?:^|[\s"'`])(?:max-w|w)-\[([^\]]+)\]/gi;
  let am: RegExpExecArray | null;
  while ((am = arbClassRe.exec(tagAttrs)) !== null) {
    if (isNarrowCssLength(am[1])) return true;
  }
  const styleWidthRe = /\b(?:max-width|maxWidth)\s*:\s*['"]?([^;'",}\n]+)|\bwidth\s*:\s*['"]?([^;'",}\n]+)/gi;
  for (const src of [tagAttrs, ...heroCssBlocks]) {
    styleWidthRe.lastIndex = 0;
    let sm: RegExpExecArray | null;
    while ((sm = styleWidthRe.exec(src)) !== null) {
      if (isNarrowCssLength(sm[1] || sm[2] || '')) return true;
    }
  }
  return false;
}

function isPlaceholderHeroSvg(svgTag: string): boolean {
  if (/\b(?:w-full|h-full|hero|banner)\b/i.test(svgTag)) return true;
  const whMatch = /\bwidth\s*=\s*["']?(\d+)(?:px)?["']?/i.exec(svgTag);
  const htMatch = /\bheight\s*=\s*["']?(\d+)(?:px)?["']?/i.exec(svgTag);
  if ((whMatch && Number(whMatch[1]) >= 120) || (htMatch && Number(htMatch[1]) >= 80)) return true;
  const vbMatch = /\bviewBox\s*=\s*["'][\d.\s-]+[\s,]+([\d.]+)[\s,]+([\d.]+)["']/i.exec(svgTag);
  if (vbMatch && (Number(vbMatch[1]) >= 120 || Number(vbMatch[2]) >= 80)) return true;
  return false;
}

function isSmallOrThumbImg(tag: string): boolean {
  if (/(?:favicon|logo-icon|avatar|\bthumbnails?\b|\bicon\b)/i.test(tag)) return true;
  if (/(?:^|[\s"'`])(?:w-(?:[1-9]|[1-4]\d)|h-(?:[1-9]|1\d|2\d))(?=$|[\s"'`])/i.test(tag)) return true;
  const arbW = /(?:^|[\s"'`])w-\[(\d+)px\]/i.exec(tag);
  const arbH = /(?:^|[\s"'`])h-\[(\d+)px\]/i.exec(tag);
  if ((arbW && Number(arbW[1]) < 240) || (arbH && Number(arbH[1]) < 120)) return true;
  const htmlW = /\bwidth\s*=\s*["']?(\d+)(?:px)?["']?/i.exec(tag);
  const htmlH = /\bheight\s*=\s*["']?(\d+)(?:px)?["']?/i.exec(tag);
  if ((htmlW && Number(htmlW[1]) < 240) || (htmlH && Number(htmlH[1]) < 120)) return true;
  const cssW = /\bwidth\s*:\s*(\d+)px/i.exec(tag);
  const cssH = /\bheight\s*:\s*(\d+)px/i.exec(tag);
  return Boolean((cssW && Number(cssW[1]) < 240) || (cssH && Number(cssH[1]) < 120));
}

function inspectHeroSegmentMedia(
  segment: HeroSegment,
  heroCssBlocks: readonly string[],
  mode: 'carousel' | 'creative-hero'
): HeroBannerCheckResult {
  if (hasNarrowHeroSizing(segment.tagAttrs, heroCssBlocks)) {
    return {
      ok: false,
      hasHeroImage: false,
      hasSvgPlaceholderHero: false,
      hasBoxedNarrowHero: true,
      heroLayoutMode: mode,
      reason: 'hero banner must be full-width edge-to-edge (remove narrow max-width/container/boxed wrapper)'
    };
  }
  const bannerMediaTags = segment.inner.match(/<(?:img|image|picture|canvas)\b[^>]*>/gi) || [];
  const fullWidthScope = [segment.tagAttrs, ...bannerMediaTags, ...heroCssBlocks].join('\n');
  const hasFullWidthMarker =
    /\bw-full\b|\bw-screen\b|\bw-\[100(?:%|vw)\]|width\s*:\s*100(?:%|vw)|\binset-0\b/i.test(fullWidthScope);

  const svgTags = segment.inner.match(/<svg\b[^>]*>/gi) || [];
  const hasLargeSvg = svgTags.some(isPlaceholderHeroSvg);
  const imgTags = segment.inner.match(/<(?:img|image|picture|source)\b[^>]*>/gi) || [];
  const hasFullBannerImg = imgTags.some((tag) => {
    if (/data:image\/svg\+xml/i.test(tag) || isSmallOrThumbImg(tag)) return false;
    const hasSrc = /\bsrc\s*=|\bsr[Cc]Set\s*=|:src\s*=|\[src\]\s*=/i.test(tag) || /\.(?:jpg|jpeg|png|webp|avif)\b/i.test(segment.inner);
    if (!hasSrc) return false;
    return !hasLargeSvg || /\b(?:w-full|w-screen|hero-banner|banner-img|object-cover|inset-0)\b/i.test(tag);
  });
  const hasFrameless3dStage =
    mode === 'creative-hero' &&
    /<(?:canvas\b|TresCanvas\b|NgtCanvas\b|Canvas\b)|@(?:threlte|react-three\/fiber)/i.test(segment.inner) &&
    !/canvas\b[^>]*(?:bg-white|background(?:-color)?\s*:\s*(?:#fff\b|#ffffff\b|white\b|rgb\(255))/i.test(segment.inner);
  const hasMedia = hasFullBannerImg || hasFrameless3dStage;
  const hasSvgPlaceholderHero = svgTags.length > 0 && (!hasMedia || (hasLargeSvg && !hasMedia));

  if (!hasMedia || hasSvgPlaceholderHero || !hasFullWidthMarker) {
    return {
      ok: false,
      hasHeroImage: hasMedia,
      hasSvgPlaceholderHero,
      hasBoxedNarrowHero: false,
      heroLayoutMode: mode,
      reason: hasSvgPlaceholderHero
        ? 'hero uses SVG card placeholder instead of a full-width photographic <img> or frameless 3D canvas'
        : !hasMedia
          ? 'hero must render a full-width photographic <img> banner or frameless 3D canvas stage'
          : 'hero banner missing full-width edge-to-edge sizing (w-full / width: 100% / inset-0)'
    };
  }
  return {
    ok: true,
    hasHeroImage: hasMedia,
    hasSvgPlaceholderHero: false,
    hasBoxedNarrowHero: false,
    heroLayoutMode: mode
  };
}

export function inspectFullWidthHeroBanner(combined: string): HeroBannerCheckResult {
  const heroCssBlocks =
    combined.match(
      /(?:^|[}\s,])(?:[a-z0-9_-]+)?(?:\.(?:hero|carousel|banner)[a-z0-9_-]*|\[aria-roledescription\s*=\s*["']carousel["']\]|\[data-hero-layout[^\]]*\])[^{]*\{[^}]+\}/gi
    ) || [];
  const carouselSegments = extractCarouselSegments(combined);
  if (carouselSegments.length > 0) {
    for (const seg of carouselSegments) {
      const res = inspectHeroSegmentMedia(seg, heroCssBlocks, 'carousel');
      if (!res.ok) return res;
    }
    return { ok: true, hasHeroImage: true, hasSvgPlaceholderHero: false, hasBoxedNarrowHero: false, heroLayoutMode: 'carousel' };
  }
  const creativeSegments = extractCreativeHeroSegments(combined);
  if (creativeSegments.length === 0) {
    return {
      ok: false,
      hasHeroImage: false,
      hasSvgPlaceholderHero: false,
      hasBoxedNarrowHero: false,
      reason: 'missing carousel or creative hero composition (aria-roledescription="carousel" or full-width [data-hero-layout] hero stage)'
    };
  }
  for (const seg of creativeSegments) {
    const res = inspectHeroSegmentMedia(seg, heroCssBlocks, 'creative-hero');
    if (!res.ok) return res;
  }
  return { ok: true, hasHeroImage: true, hasSvgPlaceholderHero: false, hasBoxedNarrowHero: false, heroLayoutMode: 'creative-hero' };
}

export function inspectFullMotionChoreography(
  combined: string,
  files?: readonly CollectedUiFile[]
): MotionChoreographyCheckResult {
  const cleaned = stripComments(combined);
  const isFrameworkSource = files
    ? files.some(
        (f) =>
          /\.(?:tsx|jsx|svelte|vue)$/i.test(f.relPath) ||
          (/\.ts$/i.test(f.relPath) && /@Component\s*\(/i.test(stripComments(f.content)))
      )
    : /import\s+[^;]*from\s+['"][^'"]+['"]|import\s+['"][^'"]+['"]/i.test(cleaned);

  const usageCode = cleaned.replace(
    /import\s+(?:type\s+)?(?:[\s\S]*?\bfrom\s+)?['"][^'"]+['"]\s*;?/g,
    ''
  );

  const hasReactMotion =
    /from\s+['"](?:motion\/react|framer-motion)['"]/i.test(cleaned) &&
    /(?:<motion\.[a-z0-9]+|\bAnimatePresence\b|\bLayoutGroup\b|\buseScroll\b|\buseSpring\b|\buseTransform\b|\buseAnimate\b)/i.test(
      usageCode
    );
  const hasNuxtMotion =
    (/from\s+['"]motion-v['"]/i.test(cleaned) &&
      /(?:<Motion\b|<AnimatePresence\b|\buseSpring\b|\buseScroll\b|\buseTransform\b)/i.test(usageCode)) ||
    (/from\s+['"]motion['"]/i.test(cleaned) && /(?<![.\w])(?:animate|inView|scroll|stagger|spring)\s*\(/i.test(usageCode));
  const hasSvelteMotion =
    (/from\s+['"]svelte\/motion['"]/i.test(cleaned) && /\b(?:new\s+)?(?:Spring|Tween|spring|tweened)\b/i.test(usageCode)) ||
    (/from\s+['"]svelte\/animate['"]/i.test(cleaned) && /\b(?:flip|animate:flip)\b/i.test(usageCode)) ||
    /\banimate:flip\b/i.test(usageCode) ||
    (/from\s+['"]motion['"]/i.test(cleaned) && /(?<![.\w])(?:animate|inView|scroll|stagger|spring)\s*\(/i.test(usageCode));
  const hasAngularMotion =
    (/from\s+['"]motion['"]/i.test(cleaned) && /(?<![.\w])(?:animate|inView|scroll|stagger|spring)\s*\(/i.test(usageCode)) ||
    /\banimate\.(?:enter|leave)\b/i.test(usageCode) ||
    (/from\s+['"]@angular\/animations['"]/i.test(cleaned) && /\b(?:trigger|transition|animate|style)\s*\(/i.test(usageCode));
  const hasMotionLibrary = hasReactMotion || hasNuxtMotion || hasSvelteMotion || hasAngularMotion;
  const hasMotionJsImport = /from\s+['"]motion(?:-v|\/react)?['"]|from\s+['"]framer-motion['"]/i.test(
    cleaned
  );
  const hasSvelteAnimate =
    (/from\s+['"]svelte\/animate['"]/i.test(cleaned) && /\bflip\b/i.test(usageCode)) ||
    /\banimate:flip\b/i.test(usageCode);

  const allowHtmlMarkers = !isFrameworkSource;
  const hasHtmlSpringSpec =
    allowHtmlMarkers &&
    /data-spring-physics\s*=\s*["'][^"'\s]*(?:stiffness|damping|mass|spring|\d)[^"']*["']/i.test(cleaned);
  const hasHtmlChoreoSpec =
    allowHtmlMarkers &&
    /(?:data-choreography\s*=\s*["'][^"'\s]*(?:stagger|staggerChildren|sequence|layout|ms)[^"']*["']|data-layout-state\s*=\s*["'][^"'\s][^"']*["'])/i.test(
      cleaned
    );
  const hasHtmlScrollSpec =
    allowHtmlMarkers &&
    /(?:data-scroll-story\s*=\s*["'][^"'\s][^"']*["']|data-scroll-progress\s*=\s*["'][^"'\s][^"']*["'])/i.test(
      cleaned
    );

  const hasSpringPhysics =
    /(?:type\s*:\s*['"]spring['"]|\buseSpring\b|\bnew\s+Spring\b|(?<![.\w])spring\s*\(|stiffness\s*:\s*\d+)/i.test(
      usageCode
    ) ||
    hasHtmlSpringSpec ||
    (hasMotionJsImport && /\btype\s*:\s*spring\b/i.test(usageCode));
  const hasSequenceOrLayout =
    /(?:\bAnimatePresence\b|\bLayoutGroup\b|\blayoutId\b|\bstaggerChildren\b|(?<![.\w])stagger\s*\(|<Motion\b|<motion\.[a-z0-9]+[^>]*\b(?:variants|layout|exit)\b|\banimate\.enter\b)/i.test(
      usageCode
    ) ||
    hasSvelteAnimate ||
    hasHtmlChoreoSpec;
  const hasMotionScrollCall =
    hasMotionJsImport &&
    /(?:(?<![.\w])scroll\s*\(\s*(?:\(|animate|[a-zA-Z_$][\w$]*\s*=>|\{[^}]*(?:target|offset|container))|(?<![.\w])inView\s*\()/i.test(
      usageCode
    );
  const hasScrollChoreography =
    /(?:\buseScroll\b|\buseTransform\b|\bwhileInView\b|\bScrollTrigger\b|\bnew\s+IntersectionObserver\b)/i.test(
      usageCode
    ) ||
    hasMotionScrollCall ||
    hasHtmlScrollSpec;

  const hasCardMotionBinding =
    /(?:<motion\.article|<motion\.div[^>]*\b(?:card|bento|tile|metric|product|feature)|<Motion\b[^>]*article|<Motion\b[^>]*\b(?:card|bento|tile|metric|product|feature)|data-spring-physics|animate\s*\([^)]*(?:card|tile|metric|bento)|tilt\.current|onCardHover|use:motionReveal)/i.test(
      usageCode
    );
  const hasCssOnlyCardHover =
    /\.(?:card|inner-card|nested-card|bento-card|bento-tile|product-card|feature-card|metric-card|content-card|glass-card|glass-surface|spring-card)\s*:hover\b[^}]*(?:transform|scale|translate)/i.test(
      cleaned
    ) ||
    /\barticle\s*:hover\b[^}]*(?:transform|scale|translate)/i.test(cleaned);

  const hasMenuMotionBinding =
    /(?:<motion\.(?:nav|a|button|span)[^>]*\b(?:nav|pill|dock|menu)|<Motion\b[^>]*(?:nav|pill|dock|menu)|layoutId\s*=\s*["'][^"']*(?:nav|pill|dock|menu|sidebar)|animate\s*\([^)]*(?:nav|pill|dock|menu)|hoverScale\b|data-spring-physics[^>]*(?:nav|dock))/i.test(
      usageCode
    );
  const hasCssOnlyMenuHover =
    /\.(?:nav-pill|nav-item|nav-link|dock-link|bottom-dock|mobile-dock|menu-item|nav-capsule|popover|menu-popover|glass-nav)\b(?:\s+a|\s+button)?\s*\{[^}]*(?:transition\s*:\s*[^;}]*(?:transform|all)|@keyframes)/i.test(
      cleaned
    ) ||
    /\.(?:nav-pill|nav-item|nav-link|dock-link|bottom-dock|mobile-dock|menu-item|nav-capsule|popover|menu-popover|glass-nav)\b(?:\s+a|\s+button)?\s*:hover\b[^}]*(?:transform|scale|translate)/i.test(
      cleaned
    ) ||
    /(?:<(?:nav|div)\b[^>]*(?:data-bottom-dock|glass-nav|nav-capsule|desktop-links|desktop-nav)[^>]*>[\s\S]{0,1200}?\b(?:transition-(?:all|transform)|hover:(?:scale-|[-]?translate-y-)))/i.test(
      cleaned
    );

  const pillarCount = [hasSpringPhysics, hasSequenceOrLayout, hasScrollChoreography].filter(Boolean).length;
  const hasCssOnlyEffect =
    !hasMotionLibrary &&
    /(?:@keyframes|transition\s*:|animate-|prefers-reduced-motion)/i.test(cleaned) &&
    pillarCount < 3;

  const hasThreeOrWebGlEngine =
    (/from\s+['"](?:three|@react-three\/fiber|@tresjs\/core|@threlte\/core|angular-three)['"]/i.test(cleaned) &&
      /(?:WebGLRenderer|PerspectiveCamera|useFrame|useTask|TresCanvas|NgtCanvas|<Canvas\b|THREE\.|requestAnimationFrame)/i.test(
        usageCode
      )) ||
    (/\bTHREE\.WebGLRenderer\b|\buseFrame\s*\(|\buseTask\s*\(/i.test(usageCode));
  const hasAlternativeJsEngine =
    hasThreeOrWebGlEngine ||
    (/from\s+['"]gsap['"]/i.test(cleaned) && /\bgsap\.(?:to|from|fromTo|timeline)\s*\(/i.test(usageCode)) ||
    (/\.getContext\s*\(\s*['"]2d['"]\s*\)/i.test(usageCode) && /\brequestAnimationFrame\s*\(/i.test(usageCode)) ||
    (/\b[a-zA-Z0-9_$.]+\.animate\s*\(\s*\[/i.test(usageCode)) ||
    (/\brequestAnimationFrame\s*\(/i.test(usageCode) && !usageCode.startsWith('//')) ||
    /\b(?:getTotalLength|getPointAtLength|SVGPathElement)\b/i.test(usageCode);
  const hasAnyJsEngine = hasMotionLibrary || hasAlternativeJsEngine;

  if (hasCssOnlyCardHover && !hasCardMotionBinding) {
    return {
      ok: false,
      hasMotionLibrary,
      pillarCount,
      cssOnlyDetected: true,
      missingScrollChoreography: !hasScrollChoreography,
      reason: 'CSS-only card hover transition detected — replace CSS :hover transforms with Motion spring hover/tilt choreography'
    };
  }
  if (hasCssOnlyMenuHover && !hasMenuMotionBinding) {
    return {
      ok: false,
      hasMotionLibrary,
      pillarCount,
      cssOnlyDetected: true,
      missingScrollChoreography: !hasScrollChoreography,
      reason: 'CSS-only menu or bottom-dock transition detected — use Motion active-pill/spring choreography (layoutId, Spring, or animate)'
    };
  }

  if (isFrameworkSource) {
    if (!hasAnyJsEngine) {
      return {
        ok: false,
        hasMotionLibrary: false,
        pillarCount,
        cssOnlyDetected: hasCssOnlyEffect,
        missingScrollChoreography: !hasScrollChoreography,
        reason:
          'missing JS-driven Motion, Three.js/WebGL, Canvas 2D, WAAPI, RAF, GSAP, or SVG script engine — CSS-only effects or dummy imports alone are rejected'
      };
    }
    if (hasMotionLibrary && !hasAlternativeJsEngine) {
      if (!hasScrollChoreography) {
        return {
          ok: false,
          hasMotionLibrary: true,
          pillarCount,
          cssOnlyDetected: false,
          missingScrollChoreography: true,
          reason:
            'missing mandatory scroll/inView choreography (useScroll, useTransform, whileInView, scroll(), inView(), or IntersectionObserver alongside spring + sequence/layout)'
        };
      }
      if (pillarCount < 3) {
        return {
          ok: false,
          hasMotionLibrary: true,
          pillarCount,
          cssOnlyDetected: false,
          missingScrollChoreography: false,
          reason:
            'incomplete Motion choreography detected — require all 3 pillars (spring physics, stagger/AnimatePresence/layoutId, and scroll/inView choreography)'
        };
      }
    }
    return { ok: true, hasMotionLibrary: hasAnyJsEngine, pillarCount, cssOnlyDetected: false, missingScrollChoreography: false };
  }

  const hasRuntimeChoreography =
    hasAlternativeJsEngine ||
    (pillarCount === 3 &&
      (/(?:requestAnimationFrame|IntersectionObserver)/i.test(usageCode) ||
        (hasHtmlSpringSpec && hasHtmlChoreoSpec && hasHtmlScrollSpec) ||
        hasMotionLibrary));
  if (!hasRuntimeChoreography) {
    return {
      ok: false,
      hasMotionLibrary,
      pillarCount,
      cssOnlyDetected: !hasRuntimeChoreography,
      missingScrollChoreography: !hasScrollChoreography,
      reason: !hasScrollChoreography
        ? 'missing mandatory scroll/inView choreography (useScroll, useTransform, whileInView, scroll(), inView(), or IntersectionObserver)'
        : 'CSS-only animation effect detected — must implement JS-driven Motion, Three.js/WebGL, Canvas, WAAPI, RAF, or GSAP choreography'
    };
  }
  return { ok: true, hasMotionLibrary: hasAnyJsEngine, pillarCount, cssOnlyDetected: false, missingScrollChoreography: false };
}

const IMPERATIVE_EFFECT_RE =
  /\b(?:requestAnimationFrame|cancelAnimationFrame|WebGLRenderer|new\s+(?:IntersectionObserver|ResizeObserver)|gsap\.(?:to|from|fromTo|timeline|context))\s*\(|\.getContext\s*\(\s*['"](?:2d|webgl2?|experimental-webgl)['"]\s*\)|\b[a-zA-Z0-9_$]+\.animate\s*\(\s*\[/i;

export function inspectFrameworkLifecycleCleanup(
  combined: string,
  files?: readonly CollectedUiFile[]
): { ok: boolean; reason?: string; file?: string } {
  const candidates = files && files.length > 0
    ? files.filter((f) => /\.(?:tsx|jsx|vue|svelte|ts)$/i.test(f.relPath))
    : [{ relPath: 'source', content: combined }];

  for (const f of candidates) {
    const cleaned = stripComments(f.content);
    const usage = cleaned.replace(/import\s+(?:type\s+)?(?:[\s\S]*?\bfrom\s+)?['"][^'"]+['"]\s*;?/g, '');
    if (!IMPERATIVE_EFFECT_RE.test(usage)) continue;
    const isReact = /\.(?:tsx|jsx)$/i.test(f.relPath) || /from\s+['"]react['"]|from\s+['"]motion\/react['"]/i.test(cleaned);
    const isVue = /\.vue$/i.test(f.relPath) || /from\s+['"]vue['"]|<script\s+setup/i.test(cleaned);
    const isSvelte = /\.svelte$/i.test(f.relPath) || /from\s+['"]svelte/i.test(cleaned);
    const isAngular = /@Component\s*\(|from\s+['"]@angular\/core['"]/i.test(cleaned);

    if (isReact) {
      if (!/\b(?:useEffect|useLayoutEffect)\s*\(/i.test(usage) || !/return\s*\(\s*\)\s*=>|return\s+function|\b(?:cancelAnimationFrame|dispose|disconnect|revert|cancel)\s*\(/i.test(usage)) {
        return { ok: false, file: f.relPath, reason: 'Next.js/React imperative JS/Three.js/RAF effect requires useEffect mount + cleanup return' };
      }
    } else if (isVue) {
      if (!/\bonMounted\s*\(/i.test(usage) || !/\b(?:onBeforeUnmount|onUnmounted|onScopeDispose)\s*\(/i.test(usage)) {
        return { ok: false, file: f.relPath, reason: 'Nuxt/Vue imperative JS/Three.js/RAF effect requires onMounted + onBeforeUnmount cleanup' };
      }
    } else if (isSvelte) {
      if (!/\b(?:onMount|\$effect)\s*\(/i.test(usage) || !/return\s*\(\s*\)\s*=>|return\s+function|\bonDestroy\s*\(|\b(?:cancelAnimationFrame|dispose|disconnect)\s*\(/i.test(usage)) {
        return { ok: false, file: f.relPath, reason: 'SvelteKit imperative JS/Three.js/RAF effect requires onMount + cleanup return/onDestroy' };
      }
    } else if (isAngular) {
      if (!/\b(?:afterNextRender|afterRender|ngAfterViewInit)\b/i.test(usage) || !/\b(?:DestroyRef|onDestroy|ngOnDestroy)\b/i.test(usage)) {
        return { ok: false, file: f.relPath, reason: 'Angular imperative JS/Three.js/RAF effect requires afterNextRender + DestroyRef cleanup' };
      }
    }
  }
  return { ok: true };
}

const HARDCODED_JS_COLOR_CALL_RE =
  /(?:\.(?:fillStyle|strokeStyle|shadowColor)\s*=\s*['"`]\s*(?:#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\()|\b(?:new\s+)?(?:THREE\.)?Color\s*\(\s*(?:['"`](?:#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\()|0x[0-9a-f]{6}\b)|(?:\.animate\s*\(\s*\[|\b(?:animate|gsap\.(?:to|from|fromTo))\s*\([^)]*,\s*\{)[\s\S]{0,240}?\b(?:color|background|backgroundColor|borderColor|fill|stroke|outlineColor|boxShadow)\s*:\s*(?:\[\s*)?['"`]\s*(?:#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\()|(?::?(?:animate|initial|whileHover|whileTap|whileInView|style)\s*=\s*(?:\{\s*\{|["']\s*\{))[\s\S]{0,240}?\b(?:color|background|backgroundColor|borderColor|fill|stroke|outlineColor|boxShadow)\s*:\s*['"`]\s*(?:#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\())/i;

function extractJsScriptScope(content: string, relPath: string): string {
  if (/\.(?:css|scss)$/i.test(relPath)) return '';
  let text = stripComments(content).replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ');
  if (/\.(?:html?|htm)$/i.test(relPath)) {
    text = (text.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || []).join('\n');
  }
  return text;
}

export function inspectTokenDrivenJsColors(
  combined: string,
  files?: readonly CollectedUiFile[]
): { ok: boolean; pattern?: string; reason?: string; file?: string } {
  const targets = files && files.length > 0 ? files : [{ relPath: 'rendered.html', content: combined }];
  for (const t of targets) {
    const scope = extractJsScriptScope(t.content, t.relPath);
    if (!scope) continue;
    const match = HARDCODED_JS_COLOR_CALL_RE.exec(scope);
    if (match) {
      return {
        ok: false,
        file: t.relPath,
        pattern: match[0].replace(/\s+/g, ' ').trim().slice(0, 72),
        reason: 'Hardcoded hex/rgb literal in JS animation/canvas/WAAPI/Motion/THREE.Color call — read palette values from CSS tokens via getComputedStyle / var(--...)'
      };
    }
  }
  return { ok: true };
}

export function inspectSurfaceMotionCoverage(
  combined: string,
  files?: readonly CollectedUiFile[]
): SurfaceMotionCoverageResult {
  const cleaned = stripComments(combined);
  const usageCode = cleaned.replace(/import\s+(?:type\s+)?(?:[\s\S]*?\bfrom\s+)?['"][^'"]+['"]\s*;?/g, '');
  const motion = inspectFullMotionChoreography(combined, files);
  const hasCards = /<(?:article|motion\.article)\b|\b(?:product-card|feature-card|bento-tile|metric-card|content-card|glass-card)\b/i.test(cleaned);
  const hasBanners = /<(?:section|header)\b[^>]*(?:hero|banner|data-hero-layout)/i.test(cleaned);
  const hasCarousels = /aria-roledescription\s*=\s*["']carousel["']/i.test(cleaned);
  const hasMenus = /<nav\b|data-bottom-dock/i.test(cleaned);
  const hasAltJs = /(?:\bWebGLRenderer\b|\buseFrame\s*\(|\buseTask\s*\(|<TresCanvas|<NgtCanvas|\bgsap\.(?:to|from|fromTo)|\.animate\s*\(\s*\[|\brequestAnimationFrame\s*\()/i.test(usageCode);

  const cardsCovered = !hasCards || hasAltJs || /(?:<motion\.article|<Motion\b[^>]*article|\bwhileHover\b|\bwhileInView\b|tilt\.current|animate\s*\([^)]*(?:card|tile|metric)|data-spring-physics)/i.test(usageCode);
  const bannersCovered = !hasBanners || hasAltJs || /(?:<motion\.|<Motion\b|AnimatePresence|useScroll|useTransform|animate\s*\([^)]*hero|inView\s*\([^)]*hero|data-spring-physics|data-scroll-story)/i.test(usageCode);
  const carouselsCovered = !hasCarousels || hasAltJs || /(?:AnimatePresence|<motion\.|<Motion\b|animate\s*\(|Spring|Tween|data-spring-physics)/i.test(usageCode);
  const scrollCovered = hasAltJs || !motion.missingScrollChoreography;
  const menusCovered = !hasMenus || hasAltJs || /(?:<motion\.(?:nav|a|button)|<Motion\b[^>]*(?:nav|pill|dock)|\blayoutId\b|hoverScale|animate\s*\([^)]*(?:nav|pill|dock|menu)|data-spring-physics)/i.test(usageCode);

  const missingSurfaces: string[] = [];
  if (!cardsCovered) missingSurfaces.push('cards');
  if (!bannersCovered) missingSurfaces.push('banners');
  if (!carouselsCovered) missingSurfaces.push('carousels');
  if (!scrollCovered) missingSurfaces.push('scroll');
  if (!menusCovered) missingSurfaces.push('menus');

  const cssOnlySurfaces: string[] = [];
  if (motion.cssOnlyDetected) {
    if (/card|tile|article/i.test(motion.reason || '')) cssOnlySurfaces.push('cards');
    else if (/menu|dock/i.test(motion.reason || '')) cssOnlySurfaces.push('menus');
    else cssOnlySurfaces.push('choreography');
  }

  return { ok: motion.ok && missingSurfaces.length === 0, cardsCovered, bannersCovered, carouselsCovered, scrollCovered, menusCovered, missingSurfaces, cssOnlySurfaces };
}
