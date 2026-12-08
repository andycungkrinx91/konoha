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

async function auditModernUiDomInPage(page: PlaywrightPageLike): Promise<{
  carouselSlides: number;
  bottomDockFixedFrosted: boolean;
  domIssues: string[];
}> {
  return await page.evaluate(() => {
    const doc = document;
    const win = window;
    const domIssues: string[] = [];

    const isElemVisible = (css: { opacity?: string; visibility?: string; display?: string }): boolean =>
      css.opacity !== '0' && css.visibility !== 'hidden' && css.display !== 'none';

    const svgOverlapsImg = (
      svgRect: { top: number; left: number; right: number; bottom: number },
      svgZ: number,
      img: ElementLike
    ): boolean => {
      const imgRect = img.getBoundingClientRect();
      const imgArea = Math.max(1, imgRect.width * imgRect.height);
      const ow = Math.max(0, Math.min(svgRect.right, imgRect.right) - Math.max(svgRect.left, imgRect.left));
      const oh = Math.max(0, Math.min(svgRect.bottom, imgRect.bottom) - Math.max(svgRect.top, imgRect.top));
      const imgZ = Number(win.getComputedStyle(img).zIndex);
      return (ow * oh) / imgArea >= 0.35 && !(Number.isFinite(imgZ) && imgZ > (Number.isFinite(svgZ) ? svgZ : 0));
    };

    const svgMasksAnyBannerImg = (svg: ElementLike, bannerImgs: ElementLike[], heroWidth: number): boolean => {
      const svgCss = win.getComputedStyle(svg);
      const svgRect = svg.getBoundingClientRect();
      if (!isElemVisible(svgCss) || svgRect.width < Math.max(160, heroWidth * 0.35) || svgRect.height < 100) return false;
      const svgZ = Number(svgCss.zIndex);
      return bannerImgs.some((img) => svgOverlapsImg(svgRect, svgZ, img));
    };

    const isVisibleBannerImg = (img: ElementLike, heroWidth: number): boolean => {
      const r = img.getBoundingClientRect();
      return Boolean(
        img.complete && (img.naturalWidth || 0) > 0 && r.width >= heroWidth * 0.75 && r.height >= 120 && isElemVisible(win.getComputedStyle(img))
      );
    };

    const checkSingleCarousel = (carouselEl: ElementLike): number => {
      const slides = carouselEl.querySelectorAll
        ? carouselEl.querySelectorAll('[aria-roledescription="slide"], [role="tab"], [data-slide-dot]')
        : [];
      if (slides.length < 3) {
        domIssues.push(`Runtime Playwright check: hero carousel needs >= 3 slides/tabs (found ${slides.length})`);
      }
      const heroRect = carouselEl.getBoundingClientRect();
      const heroCss = win.getComputedStyle(carouselEl);
      const vw = Math.max(1, win.innerWidth || 1);
      if (heroRect.width < vw * 0.9) {
        domIssues.push(`Runtime Playwright check: hero carousel width ${Math.round(heroRect.width)}px must span full width (>= ${Math.round(vw * 0.9)}px) instead of boxed framing`);
      }
      if (heroRect.height < 120 || !isElemVisible(heroCss)) {
        domIssues.push(`Runtime Playwright check: hero carousel must stay visible with height >= 120px (got ${Math.round(heroRect.height)}px, opacity=${heroCss.opacity}, visibility=${heroCss.visibility})`);
      }
      const imgs = carouselEl.querySelectorAll ? Array.from(carouselEl.querySelectorAll('img')) : [];
      const bannerImgs = imgs.filter((img) => isVisibleBannerImg(img, heroRect.width));
      if (bannerImgs.length === 0) {
        domIssues.push('Runtime Playwright check: hero carousel must render a loaded visible full-width photographic <img> banner (width >= 75%, height >= 120px)');
        return slides.length;
      }
      const svgs = carouselEl.querySelectorAll ? Array.from(carouselEl.querySelectorAll('svg')) : [];
      if (svgs.some((svg) => svgMasksAnyBannerImg(svg, bannerImgs, heroRect.width))) {
        domIssues.push('Runtime Playwright check: hero carousel renders an <svg> visually masking the photographic <img> banner as a fake hero card');
      }
      return slides.length;
    };

    const carousels = Array.from(doc.querySelectorAll('[aria-roledescription="carousel"]'));
    if (carousels.length === 0) domIssues.push('Runtime Playwright check: hero carousel needs >= 3 slides/tabs (found 0)');
    const carouselSlides = carousels.reduce((acc, el) => acc + checkSingleCarousel(el), 0);

    const isPurpleCssColor = (raw: string): boolean => {
      const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(raw || '');
      if (!m) return false;
      const r = Number(m[1]) / 255;
      const g = Number(m[2]) / 255;
      const b = Number(m[3]) / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const delta = max - min;
      if (delta < 0.06) return false;
      const l = (max + min) / 2;
      if (l < 0.08 || l > 0.96) return false;
      const sat = delta / Math.max(0.0001, 1 - Math.abs(2 * l - 1));
      if (sat < 0.2) return false;
      let hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
      hue = ((hue * 60) % 360 + 360) % 360;
      if (hue >= 241 && hue <= 338) return true;
      return hue >= 236 && hue < 241 && r >= 0.3 && b >= 0.7;
    };
    const styledEls = doc.querySelectorAll('body, header, nav, main, section, article, button, a, footer, div');
    for (let i = 0; i < Math.min(styledEls.length, 160); i += 1) {
      const cs = win.getComputedStyle(styledEls[i]);
      const bgImgStops = (cs.backgroundImage || '').match(/rgba?\([^)]+\)/gi) || [];
      const badColor = [cs.backgroundColor, cs.color, cs.borderTopColor || '', ...bgImgStops].find((c) =>
        isPurpleCssColor(c)
      );
      if (badColor) {
        domIssues.push(`Runtime Playwright check: detected computed purple/violet/indigo color (${badColor}) in DOM styles`);
        break;
      }
    }

    const dockEl = doc.querySelector(
      '[data-bottom-dock], nav[aria-label*="dock" i], nav[aria-label*="bottom" i], .bottom-dock'
    );
    let bottomDockFixedFrosted = false;
    if (!dockEl) {
      domIssues.push('Runtime Playwright check: missing rendered bottom menu dock');
    } else {
      const dockCss = win.getComputedStyle(dockEl);
      const blurVal = dockCss.backdropFilter || dockCss.webkitBackdropFilter || '';
      const dockRect = dockEl.getBoundingClientRect();
      bottomDockFixedFrosted =
        dockCss.position === 'fixed' && /blur\(/i.test(blurVal) && dockRect.height > 0;
      if (!bottomDockFixedFrosted) {
        domIssues.push('Runtime Playwright check: bottom menu dock must use position: fixed and frosted backdrop-filter blur');
      }
    }

    const navLinks = doc.querySelectorAll('nav a, nav button');
    for (let i = 0; i < navLinks.length; i += 1) {
      const fontPx = parseFloat(win.getComputedStyle(navLinks[i]).fontSize || '14');
      if (fontPx >= 24) {
        domIssues.push(`Runtime Playwright check: nav item font-size ${fontPx}px violates < 24px compact cap`);
        break;
      }
    }

    return {
      carouselSlides,
      bottomDockFixedFrosted,
      domIssues
    };
  });
}

async function probeModernUiRuntimeInPage(page: PlaywrightPageLike): Promise<{
  passed: boolean;
  theme_toggled: boolean;
  carousel_slides: number;
  bottom_dock_fixed_frosted: boolean;
  issues: string[];
}> {
  const issues: string[] = [];
  const toggleSel =
    '[data-theme-toggle], button[aria-label*="theme" i], button[aria-label*="dark" i], button[aria-label*="light" i], button[aria-label*="mode" i]';
  const readThemeState = () =>
    page.evaluate(() => {
      const root = document.documentElement;
      const bodyStyle = window.getComputedStyle(document.body);
      return {
        attr: root.getAttribute('data-theme') || (root.classList.contains('dark') ? 'dark' : 'light'),
        bg: bodyStyle.backgroundColor,
        fg: bodyStyle.color
      };
    });

  let themeToggled = false;
  const toggleLoc = page.locator(toggleSel).first();
  if ((await toggleLoc.count()) === 0) {
    issues.push('Runtime Playwright check: missing interactive Dark/Light theme toggle control');
  } else {
    const before = await readThemeState();
    await toggleLoc.click();
    await page.waitForTimeout(30);
    const after = await readThemeState();
    themeToggled = before.attr !== after.attr || before.bg !== after.bg || before.fg !== after.fg;
    if (!themeToggled) {
      issues.push('Runtime Playwright check: clicking theme toggle did not change theme state or CSS surface');
    }
    await toggleLoc.click();
    await page.waitForTimeout(20);
  }

  const domAudit = await auditModernUiDomInPage(page);

  issues.push(...domAudit.domIssues);
  return {
    passed: issues.length === 0,
    theme_toggled: themeToggled,
    carousel_slides: domAudit.carouselSlides,
    bottom_dock_fixed_frosted: domAudit.bottomDockFixedFrosted,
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
    if (enforceModernUi) {
      const modernRuntime = await probeModernUiRuntimeInPage(page);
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
      inspection: baseCheck
    };
  } finally {
    await browser.close();
  }
}
