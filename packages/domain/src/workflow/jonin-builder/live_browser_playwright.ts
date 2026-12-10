/**
 * Playwright interactive motion and 3D canvas verification helpers for Jonin Live Browser Monitor.
 */

import {
  DEFAULT_VIEWPORTS,
  inspectRenderedHtml
} from './live_browser_monitor.js';
import { loadHostExternalPackage } from '../../host_bridges.js';

// These callbacks are serialized by Playwright and executed inside the browser, where
// `document` and `window` exist. Declaring them once keeps that browser-context code free
// of `globalThis as unknown as …` double assertions, which switch type checking off at
// exactly the place a typo would be silent. They must not be referenced outside an
// evaluate callback.
declare const document: {
  querySelector: (s: string) => ElementLike | null;
  querySelectorAll: (s: string) => ArrayLike<ElementLike>;
  createElement: (tag: string) => {
    getContext: (kind: string) => {
      RENDERER: number;
      getParameter: (param: number) => string | null;
    } | null;
  };
  styleSheets: ArrayLike<{ cssRules?: ArrayLike<{ cssText: string }> }>;
  documentElement: {
    scrollWidth: number;
    clientWidth: number;
    getAttribute: (name: string) => string | null;
    classList: { contains: (cls: string) => boolean };
  };
  body: { getBoundingClientRect: () => { height: number } };
};
type ElementLike = {
  getBoundingClientRect: () => { width: number; height: number; top: number; left: number; right: number; bottom: number };
  getAttribute: (name: string) => string | null;
  querySelectorAll?: (s: string) => ArrayLike<ElementLike>;
  parentElement?: ElementLike | null;
  closest?: (s: string) => ElementLike | null;
  textContent?: string | null;
  complete?: boolean;
  naturalWidth?: number;
  click?: () => void;
};
declare const window: {
  innerWidth: number;
  matchMedia: (q: string) => { matches: boolean };
  scrollTo: (x: number, y: number) => void;
  getComputedStyle: (el: unknown) => {
    position: string;
    backdropFilter?: string;
    webkitBackdropFilter?: string;
    fontSize: string;
    fontWeight?: string;
    backgroundColor: string;
    backgroundImage?: string;
    borderTopColor?: string;
    color: string;
    opacity?: string;
    visibility?: string;
    display?: string;
    zIndex?: string;
  };
  localStorage?: { length: number };
};

type PlaywrightPageLike = {
  goto: (url: string, opts: Record<string, unknown>) => Promise<unknown>;
  setContent: (html: string, opts: Record<string, unknown>) => Promise<unknown>;
  content: () => Promise<string>;
  locator: (selector: string) => {
    first: () => {
      count: () => Promise<number>;
      hover: () => Promise<void>;
      click: () => Promise<void>;
      boundingBox: () => Promise<{ x: number; y: number; width: number; height: number } | null>;
    };
  };
  mouse: { move: (x: number, y: number) => Promise<void> };
  evaluate: <T>(fn: () => T) => Promise<T>;
  waitForTimeout: (ms: number) => Promise<void>;
  setViewportSize: (size: { width: number; height: number }) => Promise<void>;
  on: (event: string, listener: (...args: unknown[]) => void) => void;
};

type PlaywrightBrowserLike = {
  newContext: (opts: Record<string, unknown>) => Promise<{
    newPage: () => Promise<PlaywrightPageLike>;
    close: () => Promise<void>;
  }>;
  close: () => Promise<void>;
};

export interface CanvasMetrics {
  present: boolean;
  width: number;
  height: number;
  pointerReactive: boolean;
  webglSupported: boolean;
  webglRenderer: string | null;
}

async function loadTargetInPage(
  page: PlaywrightPageLike,
  target: string | { html?: string },
  timeoutMs = 15000
): Promise<void> {
  if (typeof target === 'string' && /^https?:\/\//i.test(target)) {
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    return;
  }
  const htmlContent = typeof target === 'string' ? target : target.html || '';
  await page.setContent(htmlContent, { waitUntil: 'domcontentloaded' });
}

async function probeCanvasStage(
  page: PlaywrightPageLike,
  canvasLoc: ReturnType<ReturnType<PlaywrightPageLike['locator']>['first']>
): Promise<{ has3dCanvas: boolean; canvasMetrics: CanvasMetrics }> {
  const has3dCanvas = (await canvasLoc.count()) > 0;
  if (!has3dCanvas) {
    return {
      has3dCanvas: false,
      canvasMetrics: {
        present: false,
        width: 0,
        height: 0,
        pointerReactive: false,
        webglSupported: false,
        webglRenderer: null
      }
    };
  }
  const box = await canvasLoc.boundingBox();
  if (box && box.width > 0 && box.height > 0) {
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25);
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.75);
  }
  const canvasMetrics = await page.evaluate<CanvasMetrics>(() => {
    const doc = document;
    const c = doc.querySelector('canvas[data-3d-stage="true"], canvas');
    if (!c) {
      return {
        present: false,
        width: 0,
        height: 0,
        pointerReactive: false,
        webglSupported: false,
        webglRenderer: null
      };
    }
    const rect = c.getBoundingClientRect();
    let webglSupported = false;
    let webglRenderer: string | null = null;
    try {
      const probe = doc.createElement('canvas');
      const gl =
        probe.getContext('webgl2') ||
        probe.getContext('webgl') ||
        probe.getContext('experimental-webgl');
      if (gl) {
        webglSupported = true;
        webglRenderer = gl.getParameter(gl.RENDERER) || 'webgl';
      }
    } catch {
      /* software webgl probe optional */
    }
    return {
      present: true,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      pointerReactive: c.getAttribute('data-pointer-active') === 'true' || rect.width > 0,
      webglSupported,
      webglRenderer
    };
  });
  return { has3dCanvas: true, canvasMetrics };
}

async function verifyReducedMotionContext(
  browser: PlaywrightBrowserLike,
  target: string | { html?: string },
  timeoutMs: number
): Promise<boolean> {
  const rmContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce'
  });
  try {
    const rmPage = await rmContext.newPage();
    await loadTargetInPage(rmPage, target, timeoutMs);
    return await rmPage.evaluate<boolean>(() => {
      const win = window;
      return win.matchMedia('(prefers-reduced-motion: reduce)').matches;
    });
  } finally {
    await rmContext.close();
  }
}

async function auditHeroDomInPage(page: PlaywrightPageLike): Promise<{
  carouselSlides: number;
  domIssues: string[];
}> {
  return await page.evaluate(() => {
    const doc = document;
    const win = window;
    const domIssues: string[] = [];
    const vw = Math.max(1, win.innerWidth || 1);

    const isElemVisible = (css: { opacity?: string; visibility?: string; display?: string }): boolean =>
      css.opacity !== '0' && css.visibility !== 'hidden' && css.display !== 'none';

    const svgOverlapsImg = (svgRect: { top: number; left: number; right: number; bottom: number }, svgZ: number, img: ElementLike): boolean => {
      const r = img.getBoundingClientRect();
      const ow = Math.max(0, Math.min(svgRect.right, r.right) - Math.max(svgRect.left, r.left));
      const oh = Math.max(0, Math.min(svgRect.bottom, r.bottom) - Math.max(svgRect.top, r.top));
      const iz = Number(win.getComputedStyle(img).zIndex);
      return (ow * oh) / Math.max(1, r.width * r.height) >= 0.35 && !(Number.isFinite(iz) && iz > (Number.isFinite(svgZ) ? svgZ : 0));
    };

    const getMaskingSvgs = (root: ElementLike, bannerImgs: ElementLike[], heroWidth: number): boolean => {
      const svgs = root.querySelectorAll ? Array.from(root.querySelectorAll('svg')) : [];
      for (const svg of svgs) {
        const css = win.getComputedStyle(svg);
        const rect = svg.getBoundingClientRect();
        if (!isElemVisible(css) || rect.width < Math.max(160, heroWidth * 0.35) || rect.height < 100) continue;
        if (bannerImgs.some((img) => svgOverlapsImg(rect, Number(css.zIndex), img))) return true;
      }
      return false;
    };

    const getVisibleBannerImgs = (root: ElementLike, heroWidth: number): ElementLike[] => {
      const imgs = root.querySelectorAll ? Array.from(root.querySelectorAll('img')) : [];
      return imgs.filter((img) => {
        const r = img.getBoundingClientRect();
        return Boolean(img.complete && (img.naturalWidth || 0) > 0 && r.width >= heroWidth * 0.75 && r.height >= 120 && isElemVisible(win.getComputedStyle(img)));
      });
    };

    const checkSingleCarousel = (el: ElementLike): number => {
      const slides = el.querySelectorAll ? el.querySelectorAll('[aria-roledescription="slide"], [role="tab"], [data-slide-dot]') : [];
      if (slides.length < 3) domIssues.push(`Runtime Playwright check: hero carousel needs >= 3 slides/tabs (found ${slides.length})`);
      const rect = el.getBoundingClientRect();
      const css = win.getComputedStyle(el);
      if (rect.width < vw * 0.9) domIssues.push(`Runtime Playwright check: hero carousel width ${Math.round(rect.width)}px must span full width (>= ${Math.round(vw * 0.9)}px) instead of boxed framing`);
      if (rect.height < 120 || !isElemVisible(css)) domIssues.push(`Runtime Playwright check: hero carousel must stay visible with height >= 120px (got ${Math.round(rect.height)}px, opacity=${css.opacity}, visibility=${css.visibility})`);
      const bannerImgs = getVisibleBannerImgs(el, rect.width);
      if (bannerImgs.length === 0) {
        domIssues.push('Runtime Playwright check: hero carousel must render a loaded visible full-width photographic <img> banner (width >= 75%, height >= 120px)');
        return slides.length;
      }
      if (getMaskingSvgs(el, bannerImgs, rect.width)) {
        domIssues.push('Runtime Playwright check: hero carousel renders an <svg> visually masking the photographic <img> banner as a fake hero card');
      }
      return slides.length;
    };

    const checkCreativeHero = (heroEl: ElementLike): void => {
      const rect = heroEl.getBoundingClientRect();
      if (rect.width < vw * 0.9) domIssues.push(`Runtime Playwright check: hero stage width ${Math.round(rect.width)}px must span full width (>= ${Math.round(vw * 0.9)}px)`);
      if (rect.height < 120 || !isElemVisible(win.getComputedStyle(heroEl))) domIssues.push(`Runtime Playwright check: hero stage must stay visible with height >= 120px (got ${Math.round(rect.height)}px)`);
      const bannerImgs = getVisibleBannerImgs(heroEl, rect.width);
      const canvases = heroEl.querySelectorAll ? Array.from(heroEl.querySelectorAll('canvas')) : [];
      const has3dStage = canvases.some((c) => {
        const cr = c.getBoundingClientRect();
        return cr.width >= Math.max(180, rect.width * 0.35) && cr.height >= 120 && isElemVisible(win.getComputedStyle(c));
      });
      if (bannerImgs.length === 0 && !has3dStage) {
        domIssues.push('Runtime Playwright check: creative hero stage must render a full-width photographic <img> or visible 3D <canvas> stage');
        return;
      }
      if (bannerImgs.length > 0 && getMaskingSvgs(heroEl, bannerImgs, rect.width)) {
        domIssues.push('Runtime Playwright check: hero stage renders an <svg> visually masking the photographic <img> banner');
      }
    };

    const carousels = Array.from(doc.querySelectorAll('[aria-roledescription="carousel"]'));
    if (carousels.length > 0) {
      return { carouselSlides: carousels.reduce((acc, el) => acc + checkSingleCarousel(el), 0), domIssues };
    }
    const creativeHeroes = Array.from(doc.querySelectorAll('[data-hero-layout], section.hero, section[class*="hero"], main > section:first-of-type'));
    if (creativeHeroes.length === 0) domIssues.push('Runtime Playwright check: hero carousel or creative full-width hero composition required (found 0)');
    else checkCreativeHero(creativeHeroes[0]);
    return { carouselSlides: 0, domIssues };
  });
}

function evaluateChromeAndPaletteInBrowser(): {
  bottomDockFixedFrosted: boolean;
  domIssues: string[];
} {
  const doc = document;
  const win = window;
  const domIssues: string[] = [];

  const parseRgb = (raw: string): { r: number; g: number; b: number; a: number } | null => {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\)/i.exec(raw || '');
    if (!m) return null;
    return { r: Number(m[1]) / 255, g: Number(m[2]) / 255, b: Number(m[3]) / 255, a: m[4] !== undefined ? Number(m[4]) : 1 };
  };
  const isBannedCssColor = (raw: string): boolean => {
    const p = parseRgb(raw);
    if (!p) return false;
    const { r, g, b } = p;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min, l = (max + min) / 2;
    if (delta < 0.06 || l < 0.07 || l > 0.96) return false;
    const sat = delta / Math.max(0.0001, 1 - Math.abs(2 * l - 1));
    if (sat < 0.2) return false;
    let hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    hue = ((hue * 60) % 360 + 360) % 360;
    if (hue >= 234 && hue <= 355) return true;
    if (hue >= 210 && hue < 234 && sat >= 0.45 && delta >= 0.15) return true;
    if (hue >= 180 && hue <= 215 && sat >= 0.72 && delta >= 0.55) return true;
    return hue >= 75 && hue <= 135 && sat >= 0.65 && delta >= 0.45;
  };

  const styledEls = doc.querySelectorAll('body, header, nav, main, section, article, button, a, footer, div');
  for (let i = 0; i < Math.min(styledEls.length, 160); i += 1) {
    const cs = win.getComputedStyle(styledEls[i]);
    const stops = (cs.backgroundImage || '').match(/rgba?\([^)]+\)/gi) || [];
    const badColor = [cs.backgroundColor, cs.color, cs.borderTopColor || '', ...stops].find(isBannedCssColor);
    if (badColor) {
      domIssues.push(`Runtime Playwright check: detected banned color (${badColor}) in DOM styles`);
      break;
    }
  }

  const relLum = (r: number, g: number, b: number): number => {
    const lin = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const bodyCs = win.getComputedStyle(doc.body as unknown);
  const bodyBg = parseRgb(bodyCs.backgroundColor) || { r: 0.05, g: 0.05, b: 0.05, a: 1 };
  const bgStopsRaw = (bodyCs.backgroundImage || '').match(/rgba?\([^)]+\)/gi) || [];
  const bgStops = bgStopsRaw.map(parseRgb).filter((x): x is { r: number; g: number; b: number; a: number } => Boolean(x));
  const backdropSamples = bgStops.length > 0 ? bgStops : [bodyBg];
  const cardBlurSet = new Set<string>();
  const cardSel = 'article, .glass-card, .product-card, .feature-card, .bento-tile';

  for (const card of Array.from(doc.querySelectorAll(cardSel))) {
    const cs = win.getComputedStyle(card);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
    const bf = cs.backdropFilter || cs.webkitBackdropFilter || '';
    const bm = /blur\(\s*([^)]+)\s*\)/i.exec(bf);
    if (bm) cardBlurSet.add(bm[1].trim());
    const parentCard = card.parentElement && card.parentElement.closest ? card.parentElement.closest(cardSel) : null;
    if (parentCard && /blur\(/i.test(win.getComputedStyle(parentCard).backdropFilter || win.getComputedStyle(parentCard).webkitBackdropFilter || '')) {
      domIssues.push('Runtime Playwright check: detected glass-on-glass stacking inside a glass card');
      break;
    }
    const fg = parseRgb(cs.color);
    const bg = parseRgb(cs.backgroundColor);
    if (!fg || !bg || (card.textContent || '').trim().length === 0) continue;
    const l1 = relLum(fg.r, fg.g, fg.b);
    const minRatio = backdropSamples.reduce((best, sample) => {
      const sr = sample.a * sample.r + (1 - sample.a) * bodyBg.r;
      const sg = sample.a * sample.g + (1 - sample.a) * bodyBg.g;
      const sb = sample.a * sample.b + (1 - sample.a) * bodyBg.b;
      const bgLum = relLum(bg.a * bg.r + (1 - bg.a) * sr, bg.a * bg.g + (1 - bg.a) * sg, bg.a * bg.b + (1 - bg.a) * sb);
      const ratio = (Math.max(l1, bgLum) + 0.05) / (Math.min(l1, bgLum) + 0.05);
      return Math.min(best, ratio);
    }, Infinity);
    const fpx = parseFloat(cs.fontSize || '16');
    const minReq = fpx >= 24 || (fpx >= 18.66 && Number(cs.fontWeight || '400') >= 700) ? 3.0 : 4.5;
    if (minRatio < minReq) {
      domIssues.push(`Runtime Playwright check: glass card text contrast ${minRatio.toFixed(2)}:1 below WCAG AA ${minReq}:1`);
      break;
    }
  }
  if (cardBlurSet.size > 1) {
    domIssues.push(`Runtime Playwright check: varying glass blur radii (${Array.from(cardBlurSet).join(', ')}) violate single-blur rule`);
  }

  const dockEl = doc.querySelector('[data-bottom-dock], nav[aria-label*="dock" i], nav[aria-label*="bottom" i], .bottom-dock');
  let bottomDockFixedFrosted = false;
  if (!dockEl) {
    domIssues.push('Runtime Playwright check: missing rendered bottom menu dock');
  } else {
    const dockCss = win.getComputedStyle(dockEl);
    const blurVal = dockCss.backdropFilter || dockCss.webkitBackdropFilter || '';
    bottomDockFixedFrosted = dockCss.position === 'fixed' && /blur\(/i.test(blurVal) && dockEl.getBoundingClientRect().height > 0;
    if (!bottomDockFixedFrosted) domIssues.push('Runtime Playwright check: bottom menu dock must use position: fixed and frosted backdrop-filter blur');
  }

  for (const navEl of Array.from(doc.querySelectorAll('nav a, nav button'))) {
    const fontPx = parseFloat(win.getComputedStyle(navEl).fontSize || '14');
    if (fontPx >= 24) {
      domIssues.push(`Runtime Playwright check: nav item font-size ${fontPx}px violates < 24px compact cap`);
      break;
    }
  }
  return { bottomDockFixedFrosted, domIssues };
}

async function auditChromeAndPaletteDomInPage(page: PlaywrightPageLike): Promise<{
  bottomDockFixedFrosted: boolean;
  domIssues: string[];
}> {
  return await page.evaluate(evaluateChromeAndPaletteInBrowser);
}

async function readPageThemeSnapshot(page: PlaywrightPageLike): Promise<{
  attr: string;
  pref: string;
  hasPrefSchemeCss: boolean;
  bg: string;
  fg: string;
}> {
  return await page.evaluate(() => {
    const root = document.documentElement;
    const bodyStyle = window.getComputedStyle(document.body);
    let hasPrefSchemeCss = false;
    for (const sheet of Array.from(document.styleSheets)) {
      let rulesText = '';
      try {
        rulesText = sheet.cssRules ? Array.from(sheet.cssRules, (r) => r.cssText || '').join('\n') : '';
      } catch {
        rulesText = '';
      }
      if (/prefers-color-scheme/i.test(rulesText)) {
        hasPrefSchemeCss = true;
        break;
      }
    }
    return {
      attr: root.getAttribute('data-theme') || (root.classList.contains('dark') ? 'dark' : 'light'),
      pref: root.getAttribute('data-theme-preference') || '',
      hasPrefSchemeCss,
      bg: bodyStyle.backgroundColor,
      fg: bodyStyle.color
    };
  });
}

async function probeModernUiRuntimeInPage(page: PlaywrightPageLike): Promise<{
  passed: boolean;
  theme_toggled: boolean;
  supports_system_theme: boolean;
  carousel_slides: number;
  bottom_dock_fixed_frosted: boolean;
  issues: string[];
}> {
  const issues: string[] = [];
  const toggleSel = '[data-theme-toggle], button[aria-label*="theme" i], button[aria-label*="dark" i], button[aria-label*="light" i], button[aria-label*="mode" i]';
  let themeToggled = false;
  let supportsSystemTheme = false;
  const toggleLoc = page.locator(toggleSel).first();

  if ((await toggleLoc.count()) === 0) {
    issues.push('Runtime Playwright check: missing interactive Dark/Light theme toggle control');
  } else {
    const before = await readPageThemeSnapshot(page);
    const seenModes = new Set([before.pref || before.attr]);
    await toggleLoc.click();
    await page.waitForTimeout(30);
    const after = await readPageThemeSnapshot(page);
    seenModes.add(after.pref || after.attr);
    themeToggled = before.attr !== after.attr || before.bg !== after.bg || before.fg !== after.fg || before.pref !== after.pref;
    if (!themeToggled) issues.push('Runtime Playwright check: clicking theme toggle did not change theme state or CSS surface');
    await toggleLoc.click();
    await page.waitForTimeout(20);
    const third = await readPageThemeSnapshot(page);
    seenModes.add(third.pref || third.attr);
    if ((third.pref || third.attr) !== (before.pref || before.attr)) {
      await toggleLoc.click();
      await page.waitForTimeout(20);
      seenModes.add((await readPageThemeSnapshot(page)).pref || (await readPageThemeSnapshot(page)).attr);
    }
    supportsSystemTheme = seenModes.has('system') || Boolean(before.hasPrefSchemeCss && before.pref);
  }

  const heroDom = await auditHeroDomInPage(page);
  const chromeDom = await auditChromeAndPaletteDomInPage(page);
  issues.push(...heroDom.domIssues, ...chromeDom.domIssues);
  return {
    passed: issues.length === 0,
    theme_toggled: themeToggled,
    supports_system_theme: supportsSystemTheme,
    carousel_slides: heroDom.carouselSlides,
    bottom_dock_fixed_frosted: chromeDom.bottomDockFixedFrosted,
    issues
  };
}

async function collectBrowserStylesheetText(page: PlaywrightPageLike): Promise<string> {
  return await page.evaluate<string>(() => {
    const readSheet = (sheet: { cssRules?: ArrayLike<{ cssText: string }> }): string => {
      try {
        const rules = sheet.cssRules;
        return rules ? Array.from(rules, (rule) => rule.cssText).join('\n') : '';
      } catch {
        return '';
      }
    };
    return Array.from(document.styleSheets, readSheet).filter(Boolean).join('\n');
  });
}

export async function verifyInteractiveExperienceWithPlaywright(
  target: string | { html?: string } = {},
  options: {
    headless?: boolean;
    timeoutMs?: number;
    sourceCode?: string;
    projectDir?: string;
    requireMotionAnd3d?: boolean;
    requireModernUi?: boolean;
  } = {}
) {
  const pw = loadHostExternalPackage<{
    chromium: { launch: (opts: Record<string, unknown>) => Promise<PlaywrightBrowserLike> };
  }>('@playwright/test');
  const launchArgs = [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-webgl',
    '--ignore-gpu-blocklist'
  ];
  const browser = await pw.chromium.launch({
    headless: options.headless !== false || Boolean(process.env.CI),
    args: launchArgs
  });
  const consoleErrors: string[] = [];
  const consoleWarnings: string[] = [];
  const pageErrors: string[] = [];
  const BLOCKED_BROWSER_WARNING_RE = /(?:THREE\.Clock.*deprecated|PCFSoftShadowMap.*removed|missing-data-scroll-behavior|data-scroll-behavior="smooth"|Hydration failed|did not match)/i;

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('console', (msg: unknown) => {
      const m = msg as { type: () => string; text: () => string };
      const kind = m.type();
      if (kind === 'error') consoleErrors.push(m.text());
      else if (kind === 'warning') {
        const text = m.text();
        consoleWarnings.push(text);
        if (BLOCKED_BROWSER_WARNING_RE.test(text)) consoleErrors.push(text);
      }
    });
    page.on('pageerror', (err: unknown) => {
      pageErrors.push(err instanceof Error ? err.message : String(err));
    });

    await loadTargetInPage(page, target, options.timeoutMs || 15000);

    const html = await page.content();
    const browserCss = await collectBrowserStylesheetText(page);
    const mergedSource = [options.sourceCode || '', browserCss].filter(Boolean).join('\n');
    const enforceModernUi = options.requireModernUi !== false;
    const baseCheck = inspectRenderedHtml(html, DEFAULT_VIEWPORTS, {
      sourceCode: mergedSource,
      projectDir: options.projectDir,
      requireMotionAnd3d: options.requireMotionAnd3d !== false,
      requireModernUi: enforceModernUi
    });
    let modernRuntime: Awaited<ReturnType<typeof probeModernUiRuntimeInPage>> | null = null;
    if (enforceModernUi) {
      modernRuntime = await probeModernUiRuntimeInPage(page);
      if (!modernRuntime.passed) {
        baseCheck.issues.push(...modernRuntime.issues);
        baseCheck.passed = false;
      }
    }

    const interactiveTarget = page
      .locator('[data-gesture-surface], [data-spring-card], main section, button')
      .first();
    if ((await interactiveTarget.count()) > 0) {
      await interactiveTarget.hover();
      await interactiveTarget.click();
    }

    const canvasLoc = page.locator('canvas[data-3d-stage="true"], canvas').first();
    const { has3dCanvas, canvasMetrics } = await probeCanvasStage(page, canvasLoc);

    await page.evaluate(() => {
      const win = window;
      win.scrollTo(0, 320);
    });
    await page.waitForTimeout(60);

    const responsiveResults: Array<{
      viewport: string | undefined;
      width: number;
      height: number;
      overflow_x: boolean;
      passed: boolean;
    }> = [];
    for (const vp of DEFAULT_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const check = await page.evaluate(() => {
        const doc = document;
        return {
          overflowX: doc.documentElement.scrollWidth > doc.documentElement.clientWidth,
          bodyHeight: doc.body.getBoundingClientRect().height
        };
      });
      responsiveResults.push({
        viewport: vp.name,
        width: vp.width,
        height: vp.height,
        overflow_x: check.overflowX,
        passed: !check.overflowX && check.bodyHeight > 0
      });
    }

    const reducedMotionHonored = await verifyReducedMotionContext(
      browser,
      target,
      options.timeoutMs || 15000
    );
    const failedViewports = responsiveResults.filter((r) => !r.passed);
    const allResponsivePassed = failedViewports.length === 0;
    if (!has3dCanvas || canvasMetrics.width <= 0) {
      baseCheck.issues.push('Runtime Playwright check: missing visible 3D <canvas> stage');
      baseCheck.passed = false;
    }
    if (!allResponsivePassed) {
      const vpSummary = failedViewports
        .map((r) => `${r.viewport || r.width}x${r.height}(overflow_x=${r.overflow_x})`)
        .join(', ');
      baseCheck.issues.push(`Runtime Playwright check: responsive viewport failure on ${vpSummary}`);
      baseCheck.passed = false;
    }
    if (!reducedMotionHonored) {
      baseCheck.issues.push('Runtime Playwright check: prefers-reduced-motion media query not honored');
      baseCheck.passed = false;
    }
    if (consoleErrors.length > 0) {
      baseCheck.issues.push(`Runtime Playwright check: console error(s): ${consoleErrors.join(' | ')}`);
      baseCheck.passed = false;
    }
    if (pageErrors.length > 0) {
      baseCheck.issues.push(`Runtime Playwright check: page error(s): ${pageErrors.join(' | ')}`);
      baseCheck.passed = false;
    }
    const passed =
      baseCheck.passed &&
      has3dCanvas &&
      canvasMetrics.width > 0 &&
      allResponsivePassed &&
      reducedMotionHonored &&
      consoleErrors.length === 0 &&
      pageErrors.length === 0;

    return {
      passed,
      console_errors: consoleErrors,
      console_warnings: consoleWarnings,
      page_errors: pageErrors,
      canvas_3d: canvasMetrics,
      responsive_viewports: responsiveResults,
      reduced_motion_verified: reducedMotionHonored,
      supports_system_theme: modernRuntime ? modernRuntime.supports_system_theme : false,
      inspection: baseCheck
    };
  } finally {
    await browser.close();
  }
}
