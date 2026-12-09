#!/usr/bin/env node
/**
 * Verification Suite: Jonin First-Pass 6-Gate UI Enforcement Across All 4 Frameworks
 */
'use strict';

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const http: typeof import('node:http') = require('node:http');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');
const { ensureChromiumOrSkip } = require('./helpers/playwright_preflight.ts');

const ROOT = path.resolve(__dirname, '..');
const { buildFromText } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'build_spec'));
const server = require(path.join(ROOT, 'dist', 'src', 'server'));
const {
  auditProjectUiDirectory,
  runLiveBrowserMonitor,
  verifyInteractiveExperienceWithPlaywright
} = require(path.join(ROOT, 'dist', 'src', 'workflow', 'jonin-builder', 'live_browser_monitor'));

const GOOD_CSS = `
*, *::before, *::after { box-sizing: border-box; }
:root, [data-theme="light"] {
  --g1: #e8c6a6; --g2: #c7966c; --g3: #9e6c43; --g4: #704624;
  --bg: #f6f1eb; --text: #1c140e;
  --glass-bg: rgba(244, 236, 227, 0.80); --glass-border: rgba(28, 20, 14, 0.16);
  --glass-blur: 20px; --glass-highlight: rgba(250, 245, 240, 0.72);
  --grad-1: var(--g1); --grad-2: var(--g2); --grad-3: var(--g3); --grad-4: var(--g4);
  --bg-canvas: var(--bg); --bg-glass: var(--glass-bg); --text-primary: var(--text);
  --border-hairline: var(--glass-border);
  --glass-specular: inset 0 1px 0 var(--glass-highlight), 0 14px 36px rgba(28, 20, 14, 0.1);
  --grad-ambient: linear-gradient(135deg, var(--grad-1), var(--grad-2), var(--grad-3), var(--grad-4));
  --grad-mesh: radial-gradient(circle at 20% 20%, rgba(199, 150, 108, 0.25), transparent 50%);
}
[data-theme="dark"] {
  --g1: #2d1b0e; --g2: #553720; --g3: #835835; --g4: #b5845c;
  --bg: #14100d; --text: #f3ece5;
  --glass-bg: rgba(24, 19, 15, 0.78); --glass-border: rgba(243, 236, 229, 0.18);
  --glass-blur: 24px; --glass-highlight: rgba(243, 236, 229, 0.22);
  --glass-specular: inset 0 1px 0 var(--glass-highlight), 0 16px 40px rgba(18, 15, 14, 0.28);
}
body { margin: 0; background-color: var(--bg-canvas); background-image: var(--grad-mesh); color: var(--text-primary); }
main { padding-bottom: 5.5rem; }
.glass-nav, .glass-card, article, .product-card, .bento-tile {
  background: var(--bg-glass);
  backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  border: 1px solid var(--border-hairline);
  box-shadow: var(--glass-specular);
}
@supports not (backdrop-filter: blur(1px)) {
  .glass-nav, .glass-card, article, .product-card, .bento-tile { background: var(--bg-canvas); }
}
.hero-3d-stage { width: 100%; min-height: 420px; position: relative; perspective: 1200px; transform-style: preserve-3d; transition: transform 350ms ease; }
.hero-banner-img { width: 100%; height: 420px; object-fit: cover; display: block; }
.bottom-dock {
  position: fixed; left: 50%; transform: translateX(-50%);
  bottom: calc(12px + env(safe-area-inset-bottom));
  display: flex; gap: 8px; padding: 6px 12px;
  backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  border: 1px solid var(--border-hairline);
  box-shadow: var(--glass-specular);
}
.bottom-dock a, nav a, button { min-height: 44px; font-size: 15px; display: inline-flex; align-items: center; color: var(--text-primary); }
@media (prefers-reduced-motion: reduce) { * { animation: none; transition: none; } }
`;

interface FrameworkLayout {
  id: 'nextjs' | 'sveltekit' | 'nuxt' | 'angular';
  cssRel: string;
  viewRel: string;
  viewSource: string;
}

const FOUR_FRAMEWORK_LAYOUTS: FrameworkLayout[] = [
  {
    id: 'nextjs',
    cssRel: 'src/app/globals.css',
    viewRel: 'src/app/page.tsx',
    viewSource: `
      'use client';
      import { AnimatePresence, LayoutGroup, motion, useScroll } from 'motion/react';
      export default function Home() {
        const slides = [{ id: '1', title: 'Spatial 1', img: '/assets/hero-1.webp' }, { id: '2', title: 'Spatial 2', img: '/assets/hero-2.webp' }, { id: '3', title: 'Spatial 3', img: '/assets/hero-3.webp' }];
        useScroll();
        return (
          <LayoutGroup>
            <main className="pb-20 w-full">
              <nav aria-label="Primary" className="glass-nav">
                <a href="#hero">Hero</a>
                <button type="button" data-theme-toggle aria-label="Toggle theme" onClick={() => { document.documentElement.setAttribute('data-theme', 'light'); localStorage.setItem('konoha-theme', 'light'); }}>Theme</button>
              </nav>
              <section aria-roledescription="carousel" className="hero-3d-stage w-full">
                <AnimatePresence mode="wait">
                  <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ type: 'spring', stiffness: 260, damping: 24 }}>
                    <img className="hero-banner-img w-full object-cover" src={slides[0].img} alt={slides[0].title} />
                  </motion.div>
                </AnimatePresence>
                <button role="tab">1</button><button role="tab">2</button><button role="tab">3</button>
                <button aria-label="Next slide">Next</button>
              </section>
              <motion.article layoutId="card-1" whileHover={{ y: -4 }} className="product-card glass-card">Studio Item</motion.article>
              <nav data-bottom-dock aria-label="Bottom dock" className="bottom-dock glass-card"><a href="#hero">Home</a><a href="#items">Items</a></nav>
            </main>
          </LayoutGroup>
        );
      }
    `
  },
  {
    id: 'sveltekit',
    cssRel: 'src/app.css',
    viewRel: 'src/routes/+page.svelte',
    viewSource: `
      <script lang="ts">
        import { Spring } from 'svelte/motion';
        import { animate, inView, stagger, spring } from 'motion';
        let theme = $state('dark');
        const tilt = new Spring({ x: 0 }, { stiffness: 0.18, damping: 0.72 });
        const slides = [1, 2, 3];
        function toggleTheme() { theme = theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = theme; localStorage.setItem('konoha-theme', theme); }
        inView('[data-hero]', () => { animate('[data-hero]', { opacity: [0, 1] }, { type: spring, delay: stagger(0.06) }); });
      </script>
      <nav aria-label="Primary" class="glass-nav"><a href="#hero">Hero</a><button type="button" data-theme-toggle aria-label="Toggle dark/light theme" onclick={toggleTheme}>Mode</button></nav>
      <main class="w-full">
        <section aria-roledescription="carousel" class="hero-3d-stage w-full" data-hero>
          <img class="hero-banner-img w-full object-cover" src="/assets/svelte-hero.webp" alt="Svelte Hero Banner" />
          {#each slides as s}<button role="tab">{s}</button>{/each}<button aria-label="Next slide">Next</button>
        </section>
        <article class="bento-tile glass-card" style="transform: rotateY({tilt.current.x}deg)">Svelte Feature</article>
      </main>
      <nav data-bottom-dock aria-label="Bottom dock" class="bottom-dock"><a href="#hero">Home</a><a href="#work">Work</a></nav>
    `
  },
  {
    id: 'nuxt',
    cssRel: 'app/assets/tokens.css',
    viewRel: 'app/pages/index.vue',
    viewSource: `
      <script setup lang="ts">
        import { Motion, AnimatePresence, useScroll } from 'motion-v';
        import { stagger, spring } from 'motion';
        const theme = ref('dark');
        const slides = ['A', 'B', 'C'];
        useScroll();
        function toggleTheme() { theme.value = theme.value === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = theme.value; localStorage.setItem('konoha-theme', theme.value); }
      </script>
      <template>
        <nav aria-label="Primary" class="glass-nav"><a href="#hero">Hero</a><button type="button" data-theme-toggle aria-label="Toggle theme" @click="toggleTheme">Theme</button></nav>
        <section aria-roledescription="carousel" class="hero-3d-stage w-full">
          <AnimatePresence mode="wait"><Motion :transition="{ type: spring, delay: stagger(0.06) }"><img class="hero-banner-img w-full object-cover" src="/assets/nuxt-hero.webp" alt="Nuxt Hero Banner" /></Motion></AnimatePresence>
          <button v-for="s in slides" :key="s" role="tab">{{ s }}</button><button aria-label="Next slide">Next</button>
        </section>
        <article class="product-card glass-card">Nuxt Product</article>
        <nav data-bottom-dock aria-label="Bottom dock" class="bottom-dock"><a href="#hero">Home</a><a href="#items">Items</a></nav>
      </template>
    `
  },
  {
    id: 'angular',
    cssRel: 'src/styles.scss',
    viewRel: 'src/app/home.component.html',
    viewSource: `
      <script type="module">
        import { animate, stagger, spring, inView } from 'motion';
        animate('[data-hero]', { opacity: [0, 1] }, { type: spring, stiffness: 280, damping: 24, delay: stagger(0.06) });
        inView('[data-hero]', () => {});
      </script>
      <nav aria-label="Primary" class="glass-nav"><a href="#hero">Hero</a><button type="button" data-theme-toggle aria-label="Toggle theme" (click)="localStorage.setItem('konoha-theme', 'light')">Theme</button></nav>
      <section aria-roledescription="carousel" class="hero-3d-stage w-full" data-hero>
        <img class="hero-banner-img w-full object-cover" src="/assets/angular-hero.webp" alt="Angular Hero Banner" />
        <button role="tab">1</button><button role="tab">2</button><button role="tab">3</button><button aria-label="Next slide">Next</button>
      </section>
      <article class="feature-card glass-card">Angular Signal Card</article>
      <nav data-bottom-dock aria-label="Bottom dock" class="bottom-dock"><a href="#hero">Home</a><a href="#features">Features</a></nav>
    `
  }
];

function buildRenderableHtml(fwId: string): string {
  return `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="generator" content="Build by konoha" /><title>${fwId} First-Pass Gate</title>
  <link rel="stylesheet" href="/app.css" />
  <style>@media (prefers-reduced-motion: reduce) { * { animation: none; transition: none; } }</style>
</head>
<body data-page-transition="ready" data-choreography="stagger:60ms">
  <header><nav aria-label="Primary" class="glass-nav"><a href="#hero">${fwId}</a><button id="theme-toggle" data-theme-toggle type="button" aria-label="Toggle dark or light theme">Light mode</button></nav></header>
  <main>
    <div role="progressbar" data-scroll-progress="0"></div>
    <section aria-roledescription="carousel" class="hero-3d-stage glass-card w-full" tabindex="0" data-spring-physics="stiffness:280,damping:24" data-layout-state="active" data-scroll-story="hero">
      <img class="hero-banner-img w-full object-cover" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" alt="${fwId} Hero Banner" />
      <div id="slide-label" aria-live="polite">${fwId} Slide 1</div>
      <button role="tab" data-slide-dot="0" aria-selected="true">1</button><button role="tab" data-slide-dot="1" aria-selected="false">2</button><button role="tab" data-slide-dot="2" aria-selected="false">3</button>
      <button id="prev-slide" type="button" aria-label="Previous slide">Prev</button><button id="next-slide" type="button" aria-label="Next slide">Next</button>
    </section>
    <article class="product-card glass-card" data-gesture-surface="true" data-spring-physics="stiffness:280,damping:24" data-layout-state="collapsed" data-reveal="up">Glass Card</article>
    <canvas data-3d-stage="true" data-scroll-story="true" width="320" height="160"></canvas>
  </main>
  <footer>Build by konoha</footer>
  <nav data-bottom-dock aria-label="Bottom quick navigation" class="bottom-dock"><a href="#hero">Home</a><a href="#cards">Cards</a></nav>
  <script>
    const btn = document.getElementById('theme-toggle');
    btn.addEventListener('click', () => { const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'; document.documentElement.setAttribute('data-theme', next); localStorage.setItem('konoha-theme', next); });
    const c = document.querySelector('canvas');
    c.addEventListener('mousemove', () => c.setAttribute('data-pointer-active', 'true'));
  </script>
</body></html>`;
}

function writeFrameworkProject(root: string, layout: FrameworkLayout, cssOverride = GOOD_CSS, viewOverride?: string): string[] {
  const cssPath = path.join(root, layout.cssRel);
  const viewPath = path.join(root, layout.viewRel);
  fs.mkdirSync(path.dirname(cssPath), { recursive: true });
  fs.mkdirSync(path.dirname(viewPath), { recursive: true });
  fs.writeFileSync(cssPath, cssOverride, 'utf8');
  fs.writeFileSync(viewPath, viewOverride || layout.viewSource, 'utf8');
  return [layout.cssRel, layout.viewRel];
}

async function runTests(): Promise<void> {
  console.log('Running test_jonin_first_pass_ui_gate...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-jonin-gate-'));

  try {
    const joninRun = JSON.parse(server.runMcpAgent('jonin', { task: 'Build flagship landing page', project_path: tmpRoot }));
    assert.equal(joninRun.pre_report_ui_gate?.hard_blocking, true);
    assert.ok((joninRun.pre_report_ui_gate?.required_first_pass?.length || 0) >= 10);
    assert.ok(joninRun.pre_report_ui_gate?.required_first_pass?.includes('zero_purple_palette'));
    assert.ok(joninRun.pre_report_ui_gate?.required_first_pass?.includes('runtime_hygiene'));
    assert.ok(String(joninRun.instructions || '').includes('First-Pass 6-Gate'));

    for (const fw of FOUR_FRAMEWORK_LAYOUTS) {
      const spec = JSON.parse(buildFromText(`app-${fw.id}`, 'Flagship SaaS storefront', fw.id));
      assert.ok(spec.design_tokens.gradient_palette.css_tokens_block.includes('--g1:'));
      assert.ok(spec.design_tokens.gradient_palette.css_tokens_block.includes('--grad-1:var(--g1)'));
      assert.ok(spec.design_tokens.gradient_palette.css_tokens_block.includes('--grad-ambient:'));

      const okDir = path.join(tmpRoot, `ok-${fw.id}`);
      const files = writeFrameworkProject(okDir, fw);
      const okAudit = auditProjectUiDirectory(okDir, files);
      assert.equal(okAudit.passed, true, `${fw.id} compliant project failed: ${okAudit.issues.join(' | ')}`);
      const repOk = JSON.parse(server.reportFromAgent('jonin', `Built ${fw.id} app`, 'completed', files, null, null, okDir, null, null, ['pnpm run build exited 0']));
      assert.equal(repOk.task_status, 'completed', `${fw.id} compliant report rejected: ${repOk.reason}`);
    }

    const negativeCases = [
      { name: 'missing --grad-1..--grad-4', fw: FOUR_FRAMEWORK_LAYOUTS[0], css: GOOD_CSS.replace(/--(?:grad|g)-?[1-4]:[^\n]+/g, ''), view: undefined },
      { name: 'flat opaque product card', fw: FOUR_FRAMEWORK_LAYOUTS[1], css: GOOD_CSS, view: FOUR_FRAMEWORK_LAYOUTS[1].viewSource.replace('class="bento-tile glass-card"', 'class="product-card bg-white"') },
      { name: 'carousel with fewer than 3 slides', fw: FOUR_FRAMEWORK_LAYOUTS[2], css: GOOD_CSS, view: FOUR_FRAMEWORK_LAYOUTS[2].viewSource.replace('<button v-for="s in slides" :key="s" role="tab">{{ s }}</button>', '<button role="tab">1</button><button role="tab">2</button>') },
      { name: 'missing dark/light mode toggle', fw: FOUR_FRAMEWORK_LAYOUTS[3], css: GOOD_CSS, view: FOUR_FRAMEWORK_LAYOUTS[3].viewSource.replace(/<button[^>]*data-theme-toggle[\s\S]*?<\/button>/, '') },
      { name: 'missing frosted bottom menu dock', fw: FOUR_FRAMEWORK_LAYOUTS[0], css: GOOD_CSS, view: FOUR_FRAMEWORK_LAYOUTS[0].viewSource.replace(/<nav[^>]*data-bottom-dock[\s\S]*?<\/nav>/, '') },
      { name: 'banned purple indigo hex in Next.js', fw: FOUR_FRAMEWORK_LAYOUTS[0], css: GOOD_CSS.replace('#9e6c43', '#6366f1'), view: undefined },
      { name: 'banned Tailwind bg-purple class in SvelteKit', fw: FOUR_FRAMEWORK_LAYOUTS[1], css: GOOD_CSS, view: FOUR_FRAMEWORK_LAYOUTS[1].viewSource.replace('class="bento-tile glass-card"', 'class="bento-tile glass-card bg-purple-600"') },
      { name: 'boxed SVG hero placeholder instead of full-width photo in Nuxt', fw: FOUR_FRAMEWORK_LAYOUTS[2], css: GOOD_CSS, view: FOUR_FRAMEWORK_LAYOUTS[2].viewSource.replace('<img class="hero-banner-img w-full object-cover" src="/assets/nuxt-hero.webp" alt="Nuxt Hero Banner" />', '<svg viewBox="0 0 100 60"><rect width="100" height="60"/></svg>') },
      { name: 'CSS-only effects without full Motion choreography in Angular', fw: FOUR_FRAMEWORK_LAYOUTS[3], css: GOOD_CSS, view: FOUR_FRAMEWORK_LAYOUTS[3].viewSource.replace(/<script type="module">[\s\S]*?<\/script>/, '') },
      { name: 'CSS-only effects without Framer Motion in Next.js', fw: FOUR_FRAMEWORK_LAYOUTS[0], css: GOOD_CSS, view: FOUR_FRAMEWORK_LAYOUTS[0].viewSource.replace(/import[^\n]+motion\/react[^\n]+\n/, '').replace(/AnimatePresence|LayoutGroup|motion\.div|motion\.article|useScroll\(\);|layoutId="card-1"/g, 'div') }
    ];

    for (const tc of negativeCases) {
      const badDir = path.join(tmpRoot, `bad-${tc.name.replace(/\W+/g, '-')}`);
      const files = writeFrameworkProject(badDir, tc.fw, tc.css, tc.view);
      const repBad = JSON.parse(server.reportFromAgent('jonin', 'Attempted report', 'completed', files, null, null, badDir, null, null, ['pnpm run build exited 0']));
      assert.equal(repBad.task_status, 'rejected', `Expected hard rejection for ${tc.name}`);
      assert.ok(repBad.ui_gate && repBad.ui_gate.passed === false);
    }

    for (const fw of FOUR_FRAMEWORK_LAYOUTS) {
      const html = buildRenderableHtml(fw.id);
      const httpSrv = http.createServer((req, res) => {
        if (req.url === '/app.css') { res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' }); res.end(GOOD_CSS); return; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      });
      await new Promise<void>((r) => httpSrv.listen(0, '127.0.0.1', () => r()));
      try {
        const port = (httpSrv.address() as { port: number }).port;
        const url = `http://127.0.0.1:${port}/`;
        const mon = await runLiveBrowserMonitor({ url, headless: true });
        assert.equal(mon.status, 'passed', `Live monitor (${fw.id}) failed: ${JSON.stringify(mon.inspection.issues)}`);

        if (await ensureChromiumOrSkip(__filename, { probeLaunch: true })) {
          const pwRes = await verifyInteractiveExperienceWithPlaywright(url, { headless: true });
          assert.equal(pwRes.passed, true, `Playwright 6-gate (${fw.id}) failed: ${JSON.stringify(pwRes.inspection.issues)}`);
          if (fw.id === 'nextjs') {
            const badRuntimeHtml = buildRenderableHtml('pw-runtime')
              .replace('<link rel="stylesheet" href="/app.css" />', `<style>${GOOD_CSS}</style>`)
              .replace('</body>', `<script>const p='rgb('+(90+9)+',102,241)';document.body.style.backgroundImage='linear-gradient(135deg,'+p+',rgb(14,165,233))';const hero=document.querySelector('.hero-3d-stage');hero.style.minHeight='60px';hero.style.height='60px';document.querySelector('.hero-banner-img').style.height='60px';</script></body>`);
            const badPw = await verifyInteractiveExperienceWithPlaywright({ html: badRuntimeHtml }, { headless: true });
            assert.equal(badPw.passed, false, 'Playwright runtime must reject banned backgroundImage & <120px hero height');
            assert.ok(badPw.inspection.issues.some((m: string) => /banned color|purple\/violet\/indigo/i.test(m)));
            assert.ok(badPw.inspection.issues.some((m: string) => /height >= 120px/i.test(m)));

            const maskedSvgHtml = buildRenderableHtml('pw-svg-mask')
              .replace('<link rel="stylesheet" href="/app.css" />', `<style>${GOOD_CSS}</style>`)
              .replace('<div id="slide-label"', '<svg viewBox="0 0 800 420" style="position:absolute;inset:0;width:100%;height:420px;z-index:2"><rect width="800" height="420" fill="#9e6c43"/></svg><div id="slide-label"');
            const maskedPw = await verifyInteractiveExperienceWithPlaywright({ html: maskedSvgHtml }, { headless: true });
            assert.equal(maskedPw.passed, false, 'Playwright runtime must reject SVG masking hero <img>');
            assert.ok(maskedPw.inspection.issues.some((m: string) => /masking|SVG/i.test(m)));

            const secondBrokenHeroHtml = buildRenderableHtml('pw-multi-carousel')
              .replace('<link rel="stylesheet" href="/app.css" />', `<style>${GOOD_CSS}</style>`)
              .replace('</main>', '<section aria-roledescription="carousel" class="hero-3d-stage w-full"><img class="hero-banner-img" style="opacity:0" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" alt="Hidden"/></section></main>');
            const secondPw = await verifyInteractiveExperienceWithPlaywright({ html: secondBrokenHeroHtml }, { headless: true });
            assert.equal(secondPw.passed, false, 'Playwright audit must inspect ALL carousel containers');
            assert.ok(secondPw.inspection.issues.some((m: string) => /loaded visible full-width/i.test(m)));
          }
        }
      } finally {
        await new Promise<void>((r) => httpSrv.close(() => r()));
      }
    }

    const dashCss = GOOD_CSS.replace(/\.hero-3d-stage \{[^}]*\}/, '').replace(/\.bottom-dock \{[^}]*\}/, '');
    const dashHtml = `<!doctype html><html data-theme="dark"><head><style>${dashCss}</style></head><body data-choreography="stagger:60ms"><div role="progressbar" data-scroll-progress="0"></div><nav class="glass-nav"><a href="#metrics">Metrics</a><button data-theme-toggle onclick="document.documentElement.setAttribute('data-theme','light');localStorage.setItem('konoha-theme','light')">Theme</button></nav><main><section class="glass-card" data-spring-physics="stiffness:280,damping:24" data-layout-state="ready"><h1>Revenue</h1></section></main><script>new IntersectionObserver(()=>{});</script></body></html>`;
    const appDir = path.join(tmpRoot, 'dashboard-app');
    fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'src', 'dashboard.css'), dashCss, 'utf8');
    fs.writeFileSync(path.join(appDir, 'src', 'dashboard.html'), dashHtml, 'utf8');
    const dashFiles = ['src/dashboard.css', 'src/dashboard.html'];

    const inferred = auditProjectUiDirectory(appDir, dashFiles);
    assert.equal(inferred.surface, 'application');
    assert.equal(inferred.passed, true, `Dashboard surface must pass: ${inferred.issues.join(' | ')}`);
    assert.ok(inferred.advisories.length >= 2);
    assert.equal(auditProjectUiDirectory(appDir, dashFiles, { surface: 'marketing' }).passed, false);

    const noToggleHtml = dashHtml.replace(/<button data-theme-toggle[\s\S]*?<\/button>/, '');
    fs.writeFileSync(path.join(appDir, 'src', 'dashboard.html'), noToggleHtml, 'utf8');
    fs.writeFileSync(path.join(appDir, 'src', 'app.css'), dashCss, 'utf8');
    const noToggle = auditProjectUiDirectory(appDir, ['src/app.css', 'src/dashboard.html']);
    assert.equal(noToggle.passed, true);
    assert.ok(noToggle.advisories.some((i: string) => /Dark\/Light mode toggle/i.test(i)));
    assert.ok(auditProjectUiDirectory(appDir, ['src/app.css', 'src/dashboard.html'], { surface: 'marketing' }).issues.some((i: string) => /Dark\/Light mode toggle/i.test(i)));
    fs.writeFileSync(path.join(appDir, 'src', 'dashboard.html'), dashHtml, 'utf8');

    const applicationReport = JSON.parse(server.reportFromAgent({ agent_name: 'jonin', summary: 'Built admin dashboard', status: 'completed', files_created: dashFiles, project_path: appDir, validation: ['pnpm run build exited 0'], ui_surface: 'application' }));
    assert.equal(applicationReport.task_status, 'completed');
    const optOutReport = JSON.parse(server.reportFromAgent({ agent_name: 'jonin', summary: 'Built dashboard', status: 'completed', files_created: dashFiles, project_path: appDir, validation: ['pnpm run build exited 0'], ui_surface: 'marketing', ui_opt_out: true }));
    assert.equal(optOutReport.task_status, 'completed');
    const badSurfaceReport = JSON.parse(server.reportFromAgent({ agent_name: 'jonin', summary: 'Built dashboard', status: 'completed', files_created: dashFiles, project_path: appDir, validation: ['pnpm run build exited 0'], ui_surface: 'kiosk' }));
    assert.equal(badSurfaceReport.task_status, 'rejected');

    const palA = JSON.parse(buildFromText('determinism-alpha', 'Landing page', 'nextjs')).design_tokens.gradient_palette;
    const palB = JSON.parse(buildFromText('determinism-alpha', 'Landing page', 'nextjs')).design_tokens.gradient_palette;
    const palC = JSON.parse(buildFromText('determinism-beta', 'Landing page', 'nextjs')).design_tokens.gradient_palette;
    assert.deepEqual(palA.colors, palB.colors);
    assert.deepEqual(palA.css_tokens_block, palB.css_tokens_block);
    assert.notDeepEqual(palA.colors, palC.colors);

    const seeds = Array.from({ length: 48 }, (_, i) => `palette-seed-${i}`);
    const palettes = seeds.map((seed) => JSON.parse(buildFromText(seed, 'Landing page', 'nextjs')).design_tokens.gradient_palette);
    assert.equal(new Set(palettes.map((p: { colors: string[] }) => p.colors.join(','))).size, seeds.length);
    const { PALETTE_MOOD_NAMES, generateDualModeGradientPalette, hexToOklch } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'palette_seed'));
    for (const bannedMood of ['aubergine-studio', 'magenta-press', 'oxblood-couture', 'arctic-rose', 'cobalt-harbor']) {
      assert.equal(PALETTE_MOOD_NAMES.includes(bannedMood), false);
    }
    const minHueArc = (hues: number[]): number => {
      const sorted = [...hues].sort((a, b) => a - b);
      let gap = 0;
      for (let i = 0; i < sorted.length; i += 1) gap = Math.max(gap, (i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + 360) - sorted[i]);
      return 360 - gap;
    };
    for (const seed of seeds) {
      const dual = generateDualModeGradientPalette(seed);
      assert.notEqual(dual.light.bg.toLowerCase(), '#ffffff');
      assert.notEqual(dual.dark.bg.toLowerCase(), '#000000');
      for (const [modeName, modeData, maxC] of [['light', dual.light, 0.13], ['dark', dual.dark, 0.10]] as const) {
        const okStops = (modeData.colors as string[]).map((c) => {
          const ok = hexToOklch(c);
          assert.equal(ok.h >= 234 && ok.h <= 355 && ok.c >= 0.04, false, `banned OKLCH hue in ${modeName}: ${c}`);
          assert.equal(ok.h >= 185 && ok.h <= 215 && ok.c > 0.14, false, `banned neon cyan in ${modeName}: ${c}`);
          assert.ok(ok.c <= maxC + 0.001, `${modeName} chroma ${ok.c.toFixed(3)} exceeds ${maxC} on ${c}`);
          return ok;
        });
        assert.ok(minHueArc(okStops.map((o) => o.h)) <= 45, `${modeName} analogous hue span > 45deg`);
        const inc = okStops.every((o, i) => i === 0 || o.l - okStops[i - 1].l >= 0.118);
        const dec = okStops.every((o, i) => i === 0 || okStops[i - 1].l - o.l >= 0.118);
        assert.ok(inc || dec, `${modeName} lightness must be monotonic with >=0.12 gap`);
      }
    }
    assert.ok(new Set(palettes.map((p: { mood: { name: string } }) => p.mood.name)).size >= 4);
    console.log('  ok   dual-mode analogous OKLCH palettes, chroma caps, monotonic lightness & surface opt-out verified');

    const { inspectStandaloneFrontendUiGate, checkJoninDeliverables } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'report_deliverable_gates'));
    const multiDir = path.join(tmpRoot, 'multi-reject-check');
    fs.mkdirSync(path.join(multiDir, 'app'), { recursive: true });
    fs.writeFileSync(path.join(multiDir, 'app', 'globals.css'), ':root { --bg: #ffffff; } body { background: #ffffff; color: #0c0a0a; }', 'utf8');
    fs.writeFileSync(path.join(multiDir, 'app', 'page.html'), '<html><body><nav><a href="/">Shop</a></nav><article class="product-card bg-white">Card</article></body></html>', 'utf8');
    const batchedRes = checkJoninDeliverables(['app/globals.css', 'app/page.html'], null, multiDir, 'Attempted multi-issue UI', 'completed');
    assert.equal(batchedRes.finalStatus, 'rejected');
    assert.ok(Array.isArray(batchedRes.rejections) && batchedRes.rejections.length >= 4);

    const hygDir = path.join(tmpRoot, 'runtime-hygiene-check');
    fs.mkdirSync(path.join(hygDir, 'app'), { recursive: true });
    fs.writeFileSync(path.join(hygDir, 'package.json'), JSON.stringify({ name: 'demo-shop', dependencies: { next: '16.5.0', three: '0.187.0' } }));
    const goodHygieneHtml = '<!doctype html><html data-theme="dark" data-scroll-behavior="smooth"><head><meta name="generator" content="Build by konoha"/></head><body data-choreography="stagger:60ms"><nav class="glass-nav"><a href="/">Home</a><button data-theme-toggle onclick="document.documentElement.dataset.theme=\'light\';localStorage.setItem(\'t\',\'light\')">Theme</button></nav><main><section aria-roledescription="carousel" class="hero-3d-stage glass-card w-full" data-spring-physics="stiffness:280,damping:24" data-scroll-story="hero"><img class="hero-banner-img w-full object-cover" src="/assets/hero.webp" alt="Hero"/><button role="tab">1</button><button role="tab">2</button><button role="tab">3</button><button aria-label="Next">Next</button></section></main><nav data-bottom-dock class="bottom-dock glass-nav"><a href="#a">A</a><a href="#b">B</a></nav><script>new IntersectionObserver(()=>{});</script><footer>Build by konoha</footer></body></html>';
    fs.writeFileSync(path.join(hygDir, 'app', 'globals.css'), `${GOOD_CSS}\nhtml { scroll-behavior: smooth; }\n@media (min-width: 768px) { .bottom-dock { display: none; } }`, 'utf8');
    fs.writeFileSync(path.join(hygDir, 'app', 'page.html'), goodHygieneHtml, 'utf8');
    fs.writeFileSync(path.join(hygDir, 'app', 'scene.ts'), 'import * as THREE from "three"; export const c = new THREE.Clock();', 'utf8');
    assert.equal(auditProjectUiDirectory(hygDir, ['app/globals.css', 'app/page.html', 'app/scene.ts']).passed, false);
    fs.writeFileSync(path.join(hygDir, 'app', 'scene.ts'), 'import * as THREE from "three"; export const t = new THREE.Timer(); export const m = THREE.PCFSoftShadowMap;', 'utf8');
    assert.equal(auditProjectUiDirectory(hygDir, ['app/globals.css', 'app/page.html', 'app/scene.ts']).passed, false);
    fs.writeFileSync(path.join(hygDir, 'app', 'scene.ts'), 'export function Scene() { return "<Canvas shadows camera={{}}></Canvas>"; }', 'utf8');
    assert.equal(auditProjectUiDirectory(hygDir, ['app/globals.css', 'app/page.html', 'app/scene.ts']).passed, false);
    fs.writeFileSync(path.join(hygDir, 'app', 'scene.ts'), 'import * as THREE from "three"; export const t = new THREE.Timer(); export const s = THREE.PCFShadowMap;', 'utf8');
    fs.writeFileSync(path.join(hygDir, 'app', 'page.html'), goodHygieneHtml.replace(' data-scroll-behavior="smooth"', ''), 'utf8');
    assert.equal(auditProjectUiDirectory(hygDir, ['app/globals.css', 'app/page.html', 'app/scene.ts']).passed, false);
    fs.writeFileSync(path.join(hygDir, 'app', 'page.html'), goodHygieneHtml, 'utf8');
    assert.equal(auditProjectUiDirectory(hygDir, ['app/globals.css', 'app/page.html', 'app/scene.ts']).passed, true);
    assert.equal(inspectStandaloneFrontendUiGate(hygDir)?.passed, true);

    const { auditModernFrontendUi } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'workflow', 'jonin-builder', 'modern_ui_audit'));
    const sysCss = `${GOOD_CSS}\n@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --ink: #f3ece5; } }`;
    for (const fw of FOUR_FRAMEWORK_LAYOUTS) {
      const creativeDir = path.join(tmpRoot, `creative-${fw.id}`);
      const creativeView = fw.viewSource
        .replace(/aria-roledescription=["']carousel["']/i, 'data-hero-layout="asymmetric-editorial-split"')
        .replace(/'light'/g, "'system'");
      const scriptReCompat = creativeView.includes("matchMedia('(prefers-color-scheme: dark)')")
        ? creativeView
        : creativeView.replace('data-theme-toggle', 'data-theme-toggle data-system-sync="matchMedia(\'(prefers-color-scheme: dark)\')"');
      fs.mkdirSync(path.join(creativeDir, path.dirname(fw.cssRel)), { recursive: true });
      fs.mkdirSync(path.join(creativeDir, path.dirname(fw.viewRel)), { recursive: true });
      fs.writeFileSync(path.join(creativeDir, fw.cssRel), sysCss, 'utf8');
      fs.writeFileSync(path.join(creativeDir, fw.viewRel), scriptReCompat, 'utf8');
      const creativeAudit = auditProjectUiDirectory(creativeDir, [fw.cssRel, fw.viewRel]);
      assert.equal(creativeAudit.passed, true, `${fw.id} creative hero must pass: ${creativeAudit.issues.join(' | ')}`);
      assert.equal(creativeAudit.has_creative_hero, true);
      assert.equal(creativeAudit.supports_system_theme, true);
      fs.writeFileSync(path.join(creativeDir, fw.viewRel), scriptReCompat.replace('data-hero-layout="asymmetric-editorial-split"', 'data-hero-layout="asymmetric-editorial-split" max-w-[680px]'), 'utf8');
      assert.equal(auditProjectUiDirectory(creativeDir, [fw.cssRel, fw.viewRel]).passed, false);
    }

    // Three.js explicitly ALLOWED across all 4 frameworks (Next.js R3F, Nuxt TresJS, SvelteKit Threlte, Angular-Three)
    const threeFwFixtures: Array<{ fw: string; rel: string; code: string }> = [
      { fw: 'nextjs', rel: 'src/app/Hero3D.tsx', code: `import { useEffect } from 'react'; import { Canvas } from '@react-three/fiber'; import * as THREE from 'three'; export function Hero3D(){ useEffect(() => { const t = new THREE.Timer(); const c = new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue('--g1').trim()); let r = requestAnimationFrame(() => t.update()); return () => cancelAnimationFrame(r); }, []); return <section data-hero-layout="spatial-stage-spotlight" className="w-full"><Canvas shadows={THREE.PCFShadowMap} /></section>; }` },
      { fw: 'nuxt', rel: 'app/components/Hero3D.vue', code: `<script setup lang="ts">import { onMounted, onBeforeUnmount } from 'vue'; import { TresCanvas } from '@tresjs/core'; import * as THREE from 'three'; let raf = 0; onMounted(() => { const t = new THREE.Timer(); raf = requestAnimationFrame(() => t.update()); }); onBeforeUnmount(() => cancelAnimationFrame(raf));</script><template><section data-hero-layout="spatial-stage-spotlight" class="w-full"><TresCanvas /></section></template>` },
      { fw: 'sveltekit', rel: 'src/lib/Hero3D.svelte', code: `<script lang="ts">import { onMount } from 'svelte'; import { Canvas } from '@threlte/core'; import * as THREE from 'three'; onMount(() => { const t = new THREE.Timer(); const raf = requestAnimationFrame(() => t.update()); return () => cancelAnimationFrame(raf); });</script><section data-hero-layout="spatial-stage-spotlight" class="w-full"><Canvas /></section>` },
      { fw: 'angular', rel: 'src/app/hero3d.component.ts', code: `import { Component, DestroyRef, afterNextRender, inject } from '@angular/core'; import { NgtCanvas } from 'angular-three'; import * as THREE from 'three'; @Component({ selector: 'app-hero3d', template: '<section data-hero-layout="spatial-stage-spotlight" class="w-full"><NgtCanvas /></section>' }) export class Hero3dComponent { constructor() { const d = inject(DestroyRef); afterNextRender(() => { const t = new THREE.Timer(); const raf = requestAnimationFrame(() => t.update()); d.onDestroy(() => cancelAnimationFrame(raf)); }); } }` }
    ];
    for (const item of threeFwFixtures) {
      const threeDir = path.join(tmpRoot, `three-${item.fw}`);
      const pageHtml = goodHygieneHtml.replace(/<section aria-roledescription="carousel"[\s\S]*?<\/section>/, '');
      fs.mkdirSync(path.join(threeDir, path.dirname(item.rel)), { recursive: true });
      fs.writeFileSync(path.join(threeDir, 'app.css'), sysCss, 'utf8');
      fs.writeFileSync(path.join(threeDir, 'index.html'), pageHtml, 'utf8');
      fs.writeFileSync(path.join(threeDir, item.rel), item.code, 'utf8');
      const res = auditProjectUiDirectory(threeDir, ['app.css', 'index.html', item.rel]);
      assert.equal(res.passed, true, `Three.js must be ALLOWED in ${item.fw}: ${res.issues.join(' | ')}`);
    }

    const spatial3dHtml = `<!doctype html><html data-theme="dark"><head><style>
      :root,[data-theme="light"]{--g1:#e8c6a6;--g2:#c7966c;--g3:#9e6c43;--g4:#704624;--bg:#f6f1eb;--text:#1c140e;--glass-bg:rgba(244,236,227,0.80);--glass-border:rgba(28,20,14,0.16);--glass-blur:20px;--glass-highlight:rgba(250,245,240,0.72);--grad-1:var(--g1);--grad-2:var(--g2);--grad-3:var(--g3);--grad-4:var(--g4);--grad-ambient:linear-gradient(135deg,var(--g1),var(--g2),var(--g3),var(--g4));--grad-mesh:radial-gradient(circle,#c7966c38,transparent)}
      [data-theme="dark"]{--g1:#2d1b0e;--g2:#553720;--g3:#835835;--g4:#b5845c;--bg:#14100d;--text:#f3ece5;--glass-bg:rgba(24,19,15,0.78);--glass-border:rgba(243,236,229,0.18);--glass-blur:24px;--glass-highlight:rgba(243,236,229,0.22);--ink:var(--text)}
      @media (prefers-color-scheme: dark){:root:not([data-theme="light"]){--ink:#f3ece5}}
      body{background-color:var(--bg);background-image:var(--grad-ambient);color:var(--text)}
      .glass-nav,.glass-card{background:var(--glass-bg);backdrop-filter:blur(var(--glass-blur)) saturate(180%);border:1px solid var(--glass-border);box-shadow:inset 0 1px 0 var(--glass-highlight)}
      @supports not (backdrop-filter: blur(1px)){.glass-nav,.glass-card{background:var(--bg)}}
      .bottom-dock{position:fixed;bottom:12px;padding-bottom:env(safe-area-inset-bottom);backdrop-filter:blur(var(--glass-blur)) saturate(180%)}
      @media(min-width:768px){.bottom-dock{display:none}}@media(prefers-reduced-motion:reduce){*{animation:none}}
    </style></head><body data-choreography="stagger:60ms">
      <div role="progressbar" data-scroll-progress="0"></div>
      <nav aria-label="Primary" class="glass-nav"><a href="#hero">Brand</a><button data-theme-toggle aria-label="Toggle theme" onclick="const m=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';document.documentElement.dataset.theme=m;localStorage.setItem('t','system')">System</button></nav>
      <main><section data-hero-layout="spatial-stage-spotlight" class="w-full" data-spring-physics="stiffness:280,damping:24" data-scroll-story="hero"><canvas data-3d-stage="true" class="w-full"></canvas></section><article class="glass-card" data-spring-physics="stiffness:280,damping:24">Spec</article></main>
      <nav data-bottom-dock class="bottom-dock glass-nav"><a href="#a">A</a><a href="#b">B</a></nav>
      <script>new IntersectionObserver(()=>{});</script><footer>Build by konoha</footer></body></html>`;

    const spatialAudit = auditModernFrontendUi(spatial3dHtml);
    assert.equal(spatialAudit.passed, true, `Frameless 3D creative hero + system theme must pass: ${spatialAudit.issues.join(' | ')}`);
    assert.equal(spatialAudit.hero_layout_mode, 'creative-hero');
    assert.equal(spatialAudit.supports_system_theme, true);

    const negMutations: Array<[string, string]> = [
      ['flat bg-[var(--bg-surface)] card', spatial3dHtml.replace('<article class="glass-card" data-spring-physics="stiffness:280,damping:24">Spec</article>', '<article class="glass-card" data-spring-physics="stiffness:280,damping:24">Spec</article><div class="product-card bg-[var(--bg-surface)]">Flat</div>')],
      ['unapplied --grad-* tokens', spatial3dHtml.replace('background-image:var(--grad-ambient)', 'background-image:linear-gradient(90deg,#e8c6a6,#704624)')],
      ['background-blend-mode: screen washout', spatial3dHtml.replace('background-image:var(--grad-ambient)', 'background-image:var(--grad-ambient);background-blend-mode:screen')],
      ['CSS-only carousel without Motion', spatial3dHtml.replace('data-hero-layout="spatial-stage-spotlight"', 'aria-roledescription="carousel"').replace('data-spring-physics="stiffness:280,damping:24"', '').replace('<canvas data-3d-stage="true" class="w-full"></canvas>', '<img class="w-full" src="/a.webp" alt="A"/><button role="tab">1</button><button role="tab">2</button><button role="tab">3</button><button>Next</button>')],
      ['missing scroll choreography', spatial3dHtml.replace('data-scroll-progress="0"', '').replace('data-scroll-story="hero"', '').replace('new IntersectionObserver(()=>{});', '')],
      ['CSS-only nav transition', spatial3dHtml.replace('.glass-nav,.glass-card{', '.glass-nav a{transition:transform 200ms}.glass-nav,.glass-card{')],
      ['glass-on-glass stacking', spatial3dHtml.replace('>Spec</article>', '><div class="glass-card">Inner</div></article>')],
      ['varying blur radii', spatial3dHtml.replace('.glass-nav,.glass-card{', '.card-alt{backdrop-filter:blur(12px)}.glass-nav,.glass-card{')],
      ['pure white rgba glass tint', spatial3dHtml.replace('rgba(244,236,227,0.80)', 'rgba(255,255,255,0.72)')],
      ['colored neon glow', spatial3dHtml.replace('.glass-nav,.glass-card{', '.neon{box-shadow:0 0 24px #c7966c}.glass-nav,.glass-card{')],
      ['missing @supports fallback', spatial3dHtml.replace(/@supports not[^}]+\{[^}]+\}\s*\}/, '')],
      ['failing WCAG AA contrast over worst-case stop', spatial3dHtml.replace('--text:#1c140e', '--text:#b99574')],
      ['pure #ffffff --bg', spatial3dHtml.replace('--bg:#f6f1eb', '--bg:#ffffff')],
      ['banned SaaS blue #3B82F6', spatial3dHtml.replace('#9e6c43', '#3B82F6')],
      ['banned neon cyan >0.14 C', spatial3dHtml.replace('#9e6c43', '#00e5ff')],
      ['banned electric lime', spatial3dHtml.replace('#9e6c43', '#84cc16')],
      ['lightness step < 0.12', spatial3dHtml.replace('#704624', '#9a6840')],
      ['hardcoded JS color in script', spatial3dHtml.replace('new IntersectionObserver(()=>{});', 'new IntersectionObserver(()=>{}); const c = document.createElement("canvas").getContext("2d"); if(c) c.fillStyle="#e8c6a6";')]
    ];
    for (const [label, badHtml] of negMutations) {
      const res = auditModernFrontendUi(badHtml);
      assert.equal(res.passed, false, `Negative regression must reject ${label}`);
    }
    console.log('  ok   Three.js allowed across 4 frameworks, glassmorphism, OKLCH & JS-token adversarial regressions verified');
    console.log('PASS test_jonin_first_pass_ui_gate');
  } finally {
    rmSyncWithRetry(tmpRoot);
  }
}

runTests().catch((err) => {
  console.error('FAIL test_jonin_first_pass_ui_gate:', err);
  process.exit(1);
});
