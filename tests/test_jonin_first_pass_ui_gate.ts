#!/usr/bin/env node
/**
 * Verification Suite: Jonin First-Pass 6-Gate UI Enforcement Across All 4 Frameworks
 *
 * Verifies:
 * 1. --grad-1..--grad-4 + --grad-mesh/--grad-ambient emitted in CSS/spec tokens on first pass
 * 2. Full glassmorphism on ALL cards (product/feature/bento/content) — flat opaque cards rejected
 * 3. Hero banner >= 3-item 3D interactive animated carousel (perspective + motion + controls)
 * 4. Compact frosted-glass navigation (no full-screen >=24px menu overlays)
 * 5. Working Dark/Light mode toggle button (persisted data-theme, updating CSS vars)
 * 6. Rendered frosted-glass Bottom Menu Dock (position: fixed, blur+saturate, >=44px, safe-area)
 * Enforced in: auditProjectUiDirectory, reportFromAgent('jonin'), runLiveBrowserMonitor,
 * and verifyInteractiveExperienceWithPlaywright across Next.js 16.3, SvelteKit, Nuxt 4.3, Angular 20+.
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
  --bg-canvas: #f4efec;
  --bg-glass: rgba(255, 255, 255, 0.72);
  --text-primary: #0c0a0a;
  --border-hairline: rgba(12, 10, 10, 0.14);
  --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 14px 36px rgba(12, 10, 10, 0.1);
  --grad-1: #e11d48;
  --grad-2: #f97316;
  --grad-3: #0ea5e9;
  --grad-4: #14b8a6;
  --grad-ambient: linear-gradient(135deg, var(--grad-1), var(--grad-2), var(--grad-3), var(--grad-4));
  --grad-mesh: radial-gradient(circle at 20% 20%, rgba(225, 29, 72, 0.25), transparent 50%);
}
[data-theme="dark"] {
  --bg-canvas: #0c0a0a;
  --bg-glass: rgba(18, 15, 16, 0.68);
  --text-primary: #f4efec;
  --border-hairline: rgba(244, 239, 236, 0.18);
  --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 16px 40px rgba(0, 0, 0, 0.28);
}
body { margin: 0; background-color: var(--bg-canvas); background-image: var(--grad-mesh); color: var(--text-primary); }
main { padding-bottom: 5.5rem; }
.glass-nav, .glass-card, article, .product-card, .bento-tile {
  background: var(--bg-glass);
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
  border: 1px solid var(--border-hairline);
  box-shadow: var(--glass-specular);
}
.hero-3d-stage { width: 100%; min-height: 420px; position: relative; perspective: 1200px; transform-style: preserve-3d; transition: transform 350ms ease; }
.hero-banner-img { width: 100%; height: 420px; object-fit: cover; display: block; }
.bottom-dock {
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
  bottom: calc(12px + env(safe-area-inset-bottom));
  display: flex;
  gap: 8px;
  padding: 6px 12px;
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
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
        const slides = [
          { id: '1', title: 'Spatial 1', img: '/assets/hero-1.webp' },
          { id: '2', title: 'Spatial 2', img: '/assets/hero-2.webp' },
          { id: '3', title: 'Spatial 3', img: '/assets/hero-3.webp' }
        ];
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
              <nav data-bottom-dock aria-label="Bottom dock" className="bottom-dock glass-card">
                <a href="#hero">Home</a><a href="#items">Items</a>
              </nav>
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
        function toggleTheme() {
          theme = theme === 'dark' ? 'light' : 'dark';
          document.documentElement.dataset.theme = theme;
          localStorage.setItem('konoha-theme', theme);
        }
        inView('[data-hero]', () => { animate('[data-hero]', { opacity: [0, 1] }, { type: spring, delay: stagger(0.06) }); });
      </script>
      <nav aria-label="Primary" class="glass-nav">
        <a href="#hero">Hero</a>
        <button type="button" data-theme-toggle aria-label="Toggle dark/light theme" onclick={toggleTheme}>Mode</button>
      </nav>
      <main class="w-full">
        <section aria-roledescription="carousel" class="hero-3d-stage w-full" data-hero>
          <img class="hero-banner-img w-full object-cover" src="/assets/svelte-hero.webp" alt="Svelte Hero Banner" />
          {#each slides as s}<button role="tab">{s}</button>{/each}
          <button aria-label="Next slide">Next</button>
        </section>
        <article class="bento-tile glass-card" style="transform: rotateY({tilt.current.x}deg)">Svelte Feature</article>
      </main>
      <nav data-bottom-dock aria-label="Bottom dock" class="bottom-dock">
        <a href="#hero">Home</a><a href="#work">Work</a>
      </nav>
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
        function toggleTheme() {
          theme.value = theme.value === 'dark' ? 'light' : 'dark';
          document.documentElement.dataset.theme = theme.value;
          localStorage.setItem('konoha-theme', theme.value);
        }
      </script>
      <template>
        <nav aria-label="Primary" class="glass-nav">
          <a href="#hero">Hero</a>
          <button type="button" data-theme-toggle aria-label="Toggle theme" @click="toggleTheme">Theme</button>
        </nav>
        <section aria-roledescription="carousel" class="hero-3d-stage w-full">
          <AnimatePresence mode="wait">
            <Motion :transition="{ type: spring, delay: stagger(0.06) }">
              <img class="hero-banner-img w-full object-cover" src="/assets/nuxt-hero.webp" alt="Nuxt Hero Banner" />
            </Motion>
          </AnimatePresence>
          <button v-for="s in slides" :key="s" role="tab">{{ s }}</button>
          <button aria-label="Next slide">Next</button>
        </section>
        <article class="product-card glass-card">Nuxt Product</article>
        <nav data-bottom-dock aria-label="Bottom dock" class="bottom-dock">
          <a href="#hero">Home</a><a href="#items">Items</a>
        </nav>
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
      <nav aria-label="Primary" class="glass-nav">
        <a href="#hero">Hero</a>
        <button type="button" data-theme-toggle aria-label="Toggle theme" (click)="localStorage.setItem('konoha-theme', 'light')">Theme</button>
      </nav>
      <section aria-roledescription="carousel" class="hero-3d-stage w-full" data-hero>
        <img class="hero-banner-img w-full object-cover" src="/assets/angular-hero.webp" alt="Angular Hero Banner" />
        <button role="tab">1</button><button role="tab">2</button><button role="tab">3</button>
        <button aria-label="Next slide">Next</button>
      </section>
      <article class="feature-card glass-card">Angular Signal Card</article>
      <nav data-bottom-dock aria-label="Bottom dock" class="bottom-dock">
        <a href="#hero">Home</a><a href="#features">Features</a>
      </nav>
    `
  }
];

function buildRenderableHtml(fwId: string): string {
  return `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="generator" content="Build by konoha" />
  <title>${fwId} First-Pass Gate</title>
  <link rel="stylesheet" href="/app.css" />
  <style>@media (prefers-reduced-motion: reduce) { * { animation: none; transition: none; } }</style>
</head>
<body data-page-transition="ready" data-choreography="stagger:60ms">
  <header>
    <nav aria-label="Primary" class="glass-nav">
      <a href="#hero">${fwId}</a>
      <button id="theme-toggle" data-theme-toggle type="button" aria-label="Toggle dark or light theme">Light mode</button>
    </nav>
  </header>
  <main>
    <div role="progressbar" data-scroll-progress="0"></div>
    <section aria-roledescription="carousel" class="hero-3d-stage glass-card w-full" tabindex="0" data-spring-physics="stiffness:280,damping:24" data-layout-state="active" data-scroll-story="hero">
      <img class="hero-banner-img w-full object-cover" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" alt="${fwId} Hero Banner" />
      <div id="slide-label" aria-live="polite">${fwId} Slide 1</div>
      <button role="tab" data-slide-dot="0" aria-selected="true">1</button>
      <button role="tab" data-slide-dot="1" aria-selected="false">2</button>
      <button role="tab" data-slide-dot="2" aria-selected="false">3</button>
      <button id="prev-slide" type="button" aria-label="Previous slide">Prev</button>
      <button id="next-slide" type="button" aria-label="Next slide">Next</button>
    </section>
    <article class="product-card glass-card" data-gesture-surface="true" data-spring-physics="stiffness:280,damping:24" data-layout-state="collapsed" data-reveal="up">Glass Card</article>
    <canvas data-3d-stage="true" data-scroll-story="true" width="320" height="160"></canvas>
  </main>
  <footer>Build by konoha</footer>
  <nav data-bottom-dock aria-label="Bottom quick navigation" class="bottom-dock">
    <a href="#hero">Home</a>
    <a href="#cards">Cards</a>
  </nav>
  <script>
    const btn = document.getElementById('theme-toggle');
    btn.addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('konoha-theme', next);
    });
    const c = document.querySelector('canvas');
    c.addEventListener('mousemove', () => c.setAttribute('data-pointer-active', 'true'));
  </script>
</body>
</html>`;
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
    // Subagent contract & CSS tokens emitted on first pass
    const joninRun = JSON.parse(server.runMcpAgent('jonin', { task: 'Build flagship landing page', project_path: tmpRoot }));
    assert.equal(joninRun.pre_report_ui_gate?.hard_blocking, true);
    assert.ok((joninRun.pre_report_ui_gate?.required_first_pass?.length || 0) >= 10);
    assert.ok(joninRun.pre_report_ui_gate?.required_first_pass?.includes('zero_purple_palette'));
    assert.ok(joninRun.pre_report_ui_gate?.required_first_pass?.includes('full_framer_motion_choreography'));
    assert.ok(joninRun.pre_report_ui_gate?.required_first_pass?.includes('full_width_hero_banner_image'));
    assert.ok(joninRun.pre_report_ui_gate?.required_first_pass?.includes('runtime_hygiene'));
    assert.ok(String(joninRun.instructions || '').includes('First-Pass 6-Gate'));

    for (const fw of FOUR_FRAMEWORK_LAYOUTS) {
      const spec = JSON.parse(buildFromText(`app-${fw.id}`, 'Flagship SaaS storefront', fw.id));
      assert.ok(spec.design_tokens.gradient_palette.css_tokens_block.includes('--grad-1:'));
      assert.ok(spec.design_tokens.gradient_palette.css_tokens_block.includes('--grad-4:'));
      assert.ok(spec.design_tokens.gradient_palette.css_tokens_block.includes('--grad-ambient:'));

      // Compliant project on disk passes auditProjectUiDirectory & reportFromAgent
      const okDir = path.join(tmpRoot, `ok-${fw.id}`);
      const files = writeFrameworkProject(okDir, fw);
      const okAudit = auditProjectUiDirectory(okDir, files);
      assert.equal(okAudit.passed, true, `${fw.id} compliant project failed: ${okAudit.issues.join(' | ')}`);
      const repOk = JSON.parse(server.reportFromAgent('jonin', `Built ${fw.id} app`, 'completed', files, null, null, okDir, null, null, ['pnpm run build exited 0']));
      assert.equal(repOk.task_status, 'completed', `${fw.id} compliant report rejected: ${repOk.reason}`);
    }

    // Hard-blocking rejection for EVERY SINGLE omitted requirement across Next.js / Svelte / Nuxt / Angular
    const negativeCases = [
      {
        name: 'missing --grad-1..--grad-4',
        fw: FOUR_FRAMEWORK_LAYOUTS[0],
        css: GOOD_CSS.replace(/--grad-[1-4]:[^\n]+/g, ''),
        view: undefined
      },
      {
        name: 'flat opaque product card',
        fw: FOUR_FRAMEWORK_LAYOUTS[1],
        css: GOOD_CSS,
        view: FOUR_FRAMEWORK_LAYOUTS[1].viewSource.replace('class="bento-tile glass-card"', 'class="product-card bg-white"')
      },
      {
        name: 'carousel with fewer than 3 slides',
        fw: FOUR_FRAMEWORK_LAYOUTS[2],
        css: GOOD_CSS,
        view: FOUR_FRAMEWORK_LAYOUTS[2].viewSource.replace('<button v-for="s in slides" :key="s" role="tab">{{ s }}</button>', '<button role="tab">1</button><button role="tab">2</button>')
      },
      {
        name: 'missing dark/light mode toggle',
        fw: FOUR_FRAMEWORK_LAYOUTS[3],
        css: GOOD_CSS,
        view: FOUR_FRAMEWORK_LAYOUTS[3].viewSource.replace(/<button[^>]*data-theme-toggle[\s\S]*?<\/button>/, '')
      },
      {
        name: 'missing frosted bottom menu dock',
        fw: FOUR_FRAMEWORK_LAYOUTS[0],
        css: GOOD_CSS,
        view: FOUR_FRAMEWORK_LAYOUTS[0].viewSource.replace(/<nav[^>]*data-bottom-dock[\s\S]*?<\/nav>/, '')
      },
      {
        name: 'banned purple indigo hex in Next.js',
        fw: FOUR_FRAMEWORK_LAYOUTS[0],
        css: GOOD_CSS.replace('#0ea5e9', '#6366f1'),
        view: undefined
      },
      {
        name: 'banned Tailwind bg-purple class in SvelteKit',
        fw: FOUR_FRAMEWORK_LAYOUTS[1],
        css: GOOD_CSS,
        view: FOUR_FRAMEWORK_LAYOUTS[1].viewSource.replace('class="bento-tile glass-card"', 'class="bento-tile glass-card bg-purple-600"')
      },
      {
        name: 'boxed SVG hero placeholder instead of full-width photo in Nuxt',
        fw: FOUR_FRAMEWORK_LAYOUTS[2],
        css: GOOD_CSS,
        view: FOUR_FRAMEWORK_LAYOUTS[2].viewSource.replace('<img class="hero-banner-img w-full object-cover" src="/assets/nuxt-hero.webp" alt="Nuxt Hero Banner" />', '<svg viewBox="0 0 100 60"><rect width="100" height="60"/></svg>')
      },
      {
        name: 'CSS-only effects without full Motion choreography in Angular',
        fw: FOUR_FRAMEWORK_LAYOUTS[3],
        css: GOOD_CSS,
        view: FOUR_FRAMEWORK_LAYOUTS[3].viewSource.replace(/<script type="module">[\s\S]*?<\/script>/, '')
      },
      {
        name: 'CSS-only effects without Framer Motion in Next.js',
        fw: FOUR_FRAMEWORK_LAYOUTS[0],
        css: GOOD_CSS,
        view: FOUR_FRAMEWORK_LAYOUTS[0].viewSource
          .replace(/import[^\n]+motion\/react[^\n]+\n/, '')
          .replace(/AnimatePresence|LayoutGroup|motion\.div|motion\.article|useScroll\(\);|layoutId="card-1"/g, 'div')
      }
    ];

    for (const tc of negativeCases) {
      const badDir = path.join(tmpRoot, `bad-${tc.name.replace(/\W+/g, '-')}`);
      const files = writeFrameworkProject(badDir, tc.fw, tc.css, tc.view);
      const repBad = JSON.parse(server.reportFromAgent('jonin', 'Attempted report', 'completed', files, null, null, badDir, null, null, ['pnpm run build exited 0']));
      assert.equal(repBad.task_status, 'rejected', `Expected hard rejection for ${tc.name}`);
      assert.ok(repBad.ui_gate && repBad.ui_gate.passed === false);
      assert.ok(repBad.remediation, `Expected remediation guidance for ${tc.name}`);
    }

    // Live HTTP + external CSS + Playwright end-to-end default hard gate (requireModernUi: true)
    for (const fw of FOUR_FRAMEWORK_LAYOUTS) {
      const html = buildRenderableHtml(fw.id);
      const httpSrv = http.createServer((req, res) => {
        if (req.url === '/app.css') {
          res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
          res.end(GOOD_CSS);
          return;
        }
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
            assert.equal(badPw.passed, false, 'Playwright runtime must reject purple backgroundImage gradient & <120px hero/img height');
            assert.ok(badPw.inspection.issues.some((m: string) => /purple\/violet\/indigo/i.test(m)));
            assert.ok(badPw.inspection.issues.some((m: string) => /height >= 120px/i.test(m)));

            const maskedSvgHtml = buildRenderableHtml('pw-svg-mask')
              .replace('<link rel="stylesheet" href="/app.css" />', `<style>${GOOD_CSS}</style>`)
              .replace('<div id="slide-label"', '<svg viewBox="0 0 800 420" style="position:absolute;inset:0;width:100%;height:420px;z-index:2"><rect width="800" height="420" fill="#0ea5e9"/></svg><div id="slide-label"');
            const maskedPw = await verifyInteractiveExperienceWithPlaywright({ html: maskedSvgHtml }, { headless: true });
            assert.equal(maskedPw.passed, false, 'Playwright runtime must reject SVG masking hero <img>');
            assert.ok(maskedPw.inspection.issues.some((m: string) => /masking|SVG/i.test(m)));

            const secondBrokenHeroHtml = buildRenderableHtml('pw-multi-carousel')
              .replace('<link rel="stylesheet" href="/app.css" />', `<style>${GOOD_CSS}</style>`)
              .replace('</main>', '<section aria-roledescription="carousel" class="hero-3d-stage w-full"><img class="hero-banner-img" style="opacity:0" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" alt="Hidden"/></section></main>');
            const secondPw = await verifyInteractiveExperienceWithPlaywright({ html: secondBrokenHeroHtml }, { headless: true });
            assert.equal(secondPw.passed, false, 'Playwright audit must inspect ALL carousel containers, rejecting hidden 2nd hero img');
            assert.ok(secondPw.inspection.issues.some((m: string) => /loaded visible full-width/i.test(m)));
          }
        }
      } finally {
        await new Promise<void>((r) => httpSrv.close(() => r()));
      }
    }


    // Surface awareness: the marketing gates (3D hero carousel, bottom dock) must not
    // hard-reject dashboards/admin/docs builds that legitimately ship neither.
    const dashCss = GOOD_CSS
      .replace(/\.hero-3d-stage \{[^}]*\}/, '')
      .replace(/\.bottom-dock \{[^}]*\}/, '');
    const dashHtml = `<!doctype html>
<html data-theme="dark"><head><style>${dashCss}</style></head>
<body data-choreography="stagger:60ms">
  <div role="progressbar" data-scroll-progress="0"></div>
  <nav class="glass-nav"><a href="#metrics">Metrics</a>
    <button data-theme-toggle onclick="document.documentElement.setAttribute('data-theme','light');localStorage.setItem('konoha-theme','light')">Theme</button>
  </nav>
  <main><section class="glass-card" data-spring-physics="stiffness:280,damping:24" data-layout-state="ready"><h1>Revenue</h1></section></main>
  <script>new IntersectionObserver(()=>{});</script>
</body></html>`;
    const appDir = path.join(tmpRoot, 'dashboard-app');
    fs.mkdirSync(path.join(appDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(appDir, 'src', 'dashboard.css'), dashCss, 'utf8');
    fs.writeFileSync(path.join(appDir, 'src', 'dashboard.html'), dashHtml, 'utf8');
    const dashFiles = ['src/dashboard.css', 'src/dashboard.html'];

    const inferred = auditProjectUiDirectory(appDir, dashFiles);
    assert.equal(inferred.surface, 'application', `Expected application surface, got ${inferred.surface}`);
    assert.equal(inferred.passed, true, `Dashboard surface must pass: ${inferred.issues.join(' | ')}`);
    assert.ok(inferred.advisories.length >= 2, 'Carousel and bottom dock must be recorded as advisories');

    const forcedMarketing = auditProjectUiDirectory(appDir, dashFiles, { surface: 'marketing' });
    assert.equal(forcedMarketing.passed, false, 'Marketing surface must still enforce the carousel/dock gates');
    assert.ok(forcedMarketing.issues.some((i: string) => /carousel/i.test(i)), 'Marketing surface must block a missing hero carousel');

    // Application surfaces inherit the host theme: a missing toggle is advisory, not blocking.
    const noToggleHtml = dashHtml.replace(/<button data-theme-toggle[\s\S]*?<\/button>/, '');
    fs.writeFileSync(path.join(appDir, 'src', 'dashboard.html'), noToggleHtml, 'utf8');
    fs.writeFileSync(path.join(appDir, 'src', 'app.css'), dashCss, 'utf8');
    const noToggle = auditProjectUiDirectory(appDir, ['src/app.css', 'src/dashboard.html']);
    assert.equal(noToggle.surface, 'application', `Expected application surface, got ${noToggle.surface}`);
    assert.equal(noToggle.passed, true, `Application surface must not block on a theme toggle: ${noToggle.issues.join(' | ')}`);
    assert.ok(
      noToggle.advisories.some((i: string) => /Dark\/Light mode toggle/i.test(i)),
      'Missing application theme toggle must still be recorded as an advisory'
    );
    const marketingNoToggle = auditProjectUiDirectory(appDir, ['src/app.css', 'src/dashboard.html'], { surface: 'marketing' });
    assert.ok(
      marketingNoToggle.issues.some((i: string) => /Dark\/Light mode toggle/i.test(i)),
      'Marketing surface must still block a missing theme toggle'
    );
    fs.writeFileSync(path.join(appDir, 'src', 'dashboard.html'), dashHtml, 'utf8');

    // The report path must forward surface options into the gate instead of always
    // auditing the marketing contract.
    const applicationReport = JSON.parse(server.reportFromAgent({
      agent_name: 'jonin',
      summary: 'Built admin dashboard',
      status: 'completed',
      files_created: dashFiles,
      project_path: appDir,
      validation: ['pnpm run build exited 0'],
      ui_surface: 'application'
    }));
    assert.equal(applicationReport.task_status, 'completed', `application surface report rejected: ${applicationReport.reason}`);
    const optOutReport = JSON.parse(server.reportFromAgent({
      agent_name: 'jonin',
      summary: 'Built dashboard with recorded opt-out',
      status: 'completed',
      files_created: dashFiles,
      project_path: appDir,
      validation: ['pnpm run build exited 0'],
      ui_surface: 'marketing',
      ui_opt_out: true
    }));
    assert.equal(optOutReport.task_status, 'completed', `opt-out report rejected: ${optOutReport.reason}`);
    const badSurfaceReport = JSON.parse(server.reportFromAgent({
      agent_name: 'jonin',
      summary: 'Built dashboard',
      status: 'completed',
      files_created: dashFiles,
      project_path: appDir,
      validation: ['pnpm run build exited 0'],
      ui_surface: 'kiosk'
    }));
    assert.equal(badSurfaceReport.task_status, 'rejected', 'unknown ui_surface must be rejected, never silently ignored');
    console.log('  ok   report path forwards surface and opt-out options');

    const optedOut = auditProjectUiDirectory(appDir, dashFiles, { surface: 'marketing', optOut: true });
    assert.equal(optedOut.passed, true, `Opt-out must not block: ${optedOut.issues.join(' | ')}`);
    assert.equal(optedOut.opt_out, true);
    assert.ok(optedOut.advisories.length > 0, 'Opt-out must record every waived gate as an advisory, never silently drop it');

    // Deterministic design tokens: the same project name must always yield the same palette.
    const palA = JSON.parse(buildFromText('determinism-alpha', 'Landing page', 'nextjs')).design_tokens.gradient_palette;
    const palB = JSON.parse(buildFromText('determinism-alpha', 'Landing page', 'nextjs')).design_tokens.gradient_palette;
    const palC = JSON.parse(buildFromText('determinism-beta', 'Landing page', 'nextjs')).design_tokens.gradient_palette;
    assert.deepEqual(palA.colors, palB.colors, 'Same project name must produce an identical gradient palette');
    assert.deepEqual(palA.css_tokens_block, palB.css_tokens_block, 'Same project name must produce identical CSS tokens');
    assert.notDeepEqual(palA.colors, palC.colors, 'Different project names must still vary the palette');

    // Artistic variety: 48 seeds must yield 48 distinct palettes, each with 4 unique
    // stops from curated non-purple mood families, strictly outside purple/violet/indigo/fuchsia.
    const seeds = Array.from({ length: 48 }, (_, i) => `palette-seed-${i}`);
    const palettes = seeds.map((seed) => JSON.parse(buildFromText(seed, 'Landing page', 'nextjs')).design_tokens.gradient_palette);
    const signatures = palettes.map((p: { colors: string[] }) => p.colors.join(','));
    assert.equal(new Set(signatures).size, seeds.length, 'every seed must produce a unique palette');
    const { PALETTE_MOOD_NAMES } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'palette_seed'));
    assert.equal(PALETTE_MOOD_NAMES.includes('aubergine-studio'), false);
    assert.equal(PALETTE_MOOD_NAMES.includes('magenta-press'), false);
    for (const palette of palettes) {
      assert.equal(new Set(palette.colors).size, 4, `palette must carry 4 unique stops: ${palette.colors.join(',')}`);
      assert.ok(PALETTE_MOOD_NAMES.includes(palette.mood.name), `unknown mood family ${palette.mood.name}`);
      assert.ok(palette.css_gradient.startsWith('linear-gradient(135deg'), 'palette must emit an applied gradient');
    }
    const hexHsl = (hex: string): { hue: number; sat: number; delta: number } => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
      const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min, l = (max + min) / 2;
      const sat = delta === 0 ? 0 : delta / Math.max(0.0001, 1 - Math.abs(2 * l - 1));
      const hue = delta === 0 ? 0 : max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
      return { hue: (hue * 60 + 360) % 360, sat, delta };
    };
    for (const palette of palettes) {
      for (const color of palette.colors as string[]) {
        const { hue, sat, delta } = hexHsl(color);
        assert.equal(hue >= 235 && hue <= 338 && sat >= 0.2 && delta >= 0.06, false, `banned purple/indigo/violet stop: ${color}`);
      }
    }
    const moods = new Set(palettes.map((p: { mood: { name: string } }) => p.mood.name));
    assert.ok(moods.size >= 4, `48 seeds must span at least 4 mood families, got ${moods.size}`);
    console.log('  ok   artistic seeded palettes, surface awareness & opt-out verified');

    // Runtime hygiene gate: Three.js deprecations, PCFSoftShadowMap/bare shadows, and smooth-scroll attr
    const { inspectStandaloneFrontendUiGate, checkJoninDeliverables } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'report_deliverable_gates'));
    const multiDir = path.join(tmpRoot, 'multi-reject-check');
    fs.mkdirSync(path.join(multiDir, 'app'), { recursive: true });
    fs.writeFileSync(path.join(multiDir, 'app', 'globals.css'), ':root { --bg: #ffffff; } body { background: #ffffff; color: #0c0a0a; }', 'utf8');
    fs.writeFileSync(path.join(multiDir, 'app', 'page.html'), '<html><body><nav><a href="/">Shop</a></nav><article class="product-card bg-white">Card</article></body></html>', 'utf8');
    const batchedRes = checkJoninDeliverables(['app/globals.css', 'app/page.html'], null, multiDir, 'Attempted multi-issue UI', 'completed');
    assert.equal(batchedRes.finalStatus, 'rejected', 'Multi-issue UI must be rejected');
    assert.ok(Array.isArray(batchedRes.rejections) && batchedRes.rejections.length >= 4, `Expected >=4 rejections, got ${batchedRes.rejections?.length}`);
    assert.ok(batchedRes.summary.includes('[FIRST-PASS UI GATE REJECTED] (') && batchedRes.summary.includes('4. '), `Multi-rejection summary must batch up to 6 distinct failures cleanly: ${batchedRes.summary}`);
    assert.ok(batchedRes.rejections.every((r: { check: string }, idx: number) => idx >= 6 || batchedRes.summary.includes(`${idx + 1}. ${r.check} (`)), 'Batched summary must include up to 6 distinct check (location): pattern lines');
    const hygDir = path.join(tmpRoot, 'runtime-hygiene-check');
    fs.mkdirSync(path.join(hygDir, 'app'), { recursive: true });
    fs.writeFileSync(path.join(hygDir, 'package.json'), JSON.stringify({ name: 'demo-shop', dependencies: { next: '16.5.0', three: '0.187.0' } }));
    const goodHygieneHtml = '<!doctype html><html data-theme="dark" data-scroll-behavior="smooth"><head><meta name="generator" content="Build by konoha"/></head><body data-choreography="stagger:60ms"><nav class="glass-nav"><a href="/">Home</a><button data-theme-toggle onclick="document.documentElement.dataset.theme=\'light\';localStorage.setItem(\'t\',\'light\')">Theme</button></nav><main><section aria-roledescription="carousel" class="hero-3d-stage glass-card w-full" data-spring-physics="stiffness:280,damping:24" data-scroll-story="hero"><img class="hero-banner-img w-full object-cover" src="/assets/hero.webp" alt="Hero"/><button role="tab">1</button><button role="tab">2</button><button role="tab">3</button><button aria-label="Next">Next</button></section></main><nav data-bottom-dock class="bottom-dock glass-nav"><a href="#a">A</a><a href="#b">B</a></nav><script>new IntersectionObserver(()=>{});</script><footer>Build by konoha</footer></body></html>';
    const goodHygieneCss = `${GOOD_CSS}\nhtml { scroll-behavior: smooth; }\n@media (min-width: 768px) { .bottom-dock { display: none; } }`;
    fs.writeFileSync(path.join(hygDir, 'app', 'globals.css'), goodHygieneCss, 'utf8');
    fs.writeFileSync(path.join(hygDir, 'app', 'page.html'), goodHygieneHtml, 'utf8');

    // Case A: Deprecated THREE.Clock
    fs.writeFileSync(path.join(hygDir, 'app', 'scene.ts'), 'import * as THREE from "three"; export const c = new THREE.Clock();', 'utf8');
    const clockFail = auditProjectUiDirectory(hygDir, ['app/globals.css', 'app/page.html', 'app/scene.ts']);
    assert.equal(clockFail.passed, false, 'THREE.Clock must fail runtime_hygiene');
    assert.ok(clockFail.issues.some((i: string) => /THREE\.Clock/i.test(i)), `Expected THREE.Clock issue, got: ${clockFail.issues.join(' | ')}`);

    // Case B: Removed PCFSoftShadowMap and bare R3F <Canvas shadows>
    fs.writeFileSync(path.join(hygDir, 'app', 'scene.ts'), 'import * as THREE from "three"; export const t = new THREE.Timer(); export const m = THREE.PCFSoftShadowMap;', 'utf8');
    const softShadowFail = auditProjectUiDirectory(hygDir, ['app/globals.css', 'app/page.html', 'app/scene.ts']);
    assert.equal(softShadowFail.passed, false, 'PCFSoftShadowMap must fail runtime_hygiene');
    assert.ok(softShadowFail.issues.some((i: string) => /PCFSoftShadowMap|PCFShadowMap/i.test(i)));

    fs.writeFileSync(path.join(hygDir, 'app', 'scene.ts'), 'export function Scene() { return "<Canvas shadows camera={{}}></Canvas>"; }', 'utf8');
    const bareShadowsFail = auditProjectUiDirectory(hygDir, ['app/globals.css', 'app/page.html', 'app/scene.ts']);
    assert.equal(bareShadowsFail.passed, false, 'Bare <Canvas shadows> must fail runtime_hygiene');

    // Case C: Smooth scroll without <html data-scroll-behavior="smooth">
    fs.writeFileSync(path.join(hygDir, 'app', 'scene.ts'), 'import * as THREE from "three"; export const t = new THREE.Timer(); export const s = THREE.PCFShadowMap;', 'utf8');
    fs.writeFileSync(path.join(hygDir, 'app', 'page.html'), goodHygieneHtml.replace(' data-scroll-behavior="smooth"', ''), 'utf8');
    const scrollAttrFail = auditProjectUiDirectory(hygDir, ['app/globals.css', 'app/page.html', 'app/scene.ts']);
    assert.equal(scrollAttrFail.passed, false, 'html { scroll-behavior: smooth } without data-scroll-behavior="smooth" must fail');
    assert.ok(scrollAttrFail.issues.some((i: string) => /data-scroll-behavior="smooth"/i.test(i)));

    // Compliant runtime passes audit & review gate
    fs.writeFileSync(path.join(hygDir, 'app', 'page.html'), goodHygieneHtml, 'utf8');
    const cleanHygiene = auditProjectUiDirectory(hygDir, ['app/globals.css', 'app/page.html', 'app/scene.ts']);
    assert.equal(cleanHygiene.passed, true, `Clean runtime hygiene must pass: ${cleanHygiene.issues.join(' | ')}`);
    const standalonePass = inspectStandaloneFrontendUiGate(hygDir);
    assert.equal(standalonePass?.passed, true, `Standalone frontend gate must pass compliant Next app: ${JSON.stringify(standalonePass?.issues)}`);

    // Review gate helper blocks incomplete Next.js storefront missing dark tokens, toggle, and dock
    fs.writeFileSync(path.join(hygDir, 'app', 'globals.css'), ':root { color-scheme: light; --grad-1: #f6f1e8; } body { background-blend-mode: screen; } html { scroll-behavior: smooth; }', 'utf8');
    fs.writeFileSync(path.join(hygDir, 'app', 'page.html'), '<html><body><nav>Shop</nav></body></html>', 'utf8');
    const standaloneFail = inspectStandaloneFrontendUiGate(hygDir);
    assert.equal(standaloneFail?.passed, false, 'Incomplete Next.js storefront must be blocked by inspectStandaloneFrontendUiGate');
    console.log('  ok   runtime hygiene (THREE.Timer, PCFShadowMap, data-scroll-behavior="smooth") & standalone review gate verified');

    // Creative non-carousel heroes + 3-mode light/dark/system theme toggle across all 4 frameworks
    const { auditModernFrontendUi } = require(path.join(ROOT, 'packages', 'domain', 'dist', 'workflow', 'jonin-builder', 'modern_ui_audit'));
    const sysCss = `${GOOD_CSS}\n@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --ink: #f4efec; } }`;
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
      assert.equal(creativeAudit.passed, true, `${fw.id} creative non-carousel hero must pass: ${creativeAudit.issues.join(' | ')}`);
      assert.equal(creativeAudit.has_creative_hero, true, `${fw.id}: expected has_creative_hero=true`);
      assert.equal(creativeAudit.supports_system_theme, true, `${fw.id}: expected supports_system_theme=true`);

      const boxedCreativeView = scriptReCompat.replace('data-hero-layout="asymmetric-editorial-split"', 'data-hero-layout="asymmetric-editorial-split" max-w-[680px]');
      fs.writeFileSync(path.join(creativeDir, fw.viewRel), boxedCreativeView, 'utf8');
      const boxedFail = auditProjectUiDirectory(creativeDir, [fw.cssRel, fw.viewRel]);
      assert.equal(boxedFail.passed, false, `${fw.id}: narrow boxed creative hero must still be rejected`);
    }
    const spatial3dHtml = '<!doctype html><html data-theme="dark"><head><style>:root,[data-theme="light"]{--grad-1:#f59e0b;--grad-2:#f43f5e;--grad-3:#0ea5e9;--grad-4:#14b8a6;--grad-ambient:linear-gradient(135deg,#f59e0b,#f43f5e,#0ea5e9,#14b8a6);--grad-mesh:radial-gradient(circle,#f59e0b38,transparent)}[data-theme="dark"]{--ink:#f4efec}@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){--ink:#f4efec}}body{background-image:var(--grad-ambient)}.glass-nav,.glass-card{background:rgba(18,15,16,0.68);backdrop-filter:blur(18px) saturate(180%);border:1px solid rgba(255,255,255,0.18);box-shadow:inset 0 1px 0 rgba(255,255,255,0.22)}.bottom-dock{position:fixed;bottom:12px;padding-bottom:env(safe-area-inset-bottom);backdrop-filter:blur(18px) saturate(180%)}@media(min-width:768px){.bottom-dock{display:none}}@media(prefers-reduced-motion:reduce){*{animation:none}}</style></head><body data-choreography="stagger:60ms"><div role="progressbar" data-scroll-progress="0"></div><nav aria-label="Primary" class="glass-nav"><a href="/">Home</a><button data-theme-toggle onclick="const m=[\'light\',\'dark\',\'system\'][0];matchMedia(\'(prefers-color-scheme: dark)\');localStorage.setItem(\'konoha-theme\',m);document.documentElement.dataset.theme=m">Theme</button></nav><main><section data-hero-layout="spatial-stage-spotlight" class="w-full" data-spring-physics="stiffness:280,damping:24" data-layout-state="ready" style="transition:transform 300ms"><h1>Spatial Stage</h1><canvas data-3d-stage="true" class="w-full"></canvas></section><article class="glass-card">Spec</article></main><nav data-bottom-dock class="bottom-dock" style="min-height:44px"><a href="#a">A</a><a href="#b">B</a></nav><script>new IntersectionObserver(()=>{});</script><footer>Build by konoha</footer></body></html>';
    const spatialAudit = auditModernFrontendUi(spatial3dHtml);
    assert.equal(spatialAudit.passed, true, `Frameless 3D creative hero + system theme must pass: ${spatialAudit.issues.join(' | ')}`);
    assert.equal(spatialAudit.hero_layout_mode, 'creative-hero');
    assert.equal(spatialAudit.supports_system_theme, true);
    const negMutations: Array<[string, string]> = [
      ['flat bg-[var(--bg-surface)] card', spatial3dHtml.replace('<article class="glass-card">Spec</article>', '<article class="glass-card">Spec</article><div class="product-card bg-[var(--bg-surface)]">Flat</div>')],
      ['unapplied --grad-* tokens', spatial3dHtml.replace('body{background-image:var(--grad-ambient)}', 'body{background-image:linear-gradient(90deg,#f59e0b,#0ea5e9)}')],
      ['background-blend-mode: screen washout', spatial3dHtml.replace('body{background-image:var(--grad-ambient)}', 'body{background-image:var(--grad-ambient);background-blend-mode:screen}')],
      ['CSS-only carousel without Motion', spatial3dHtml.replace('data-hero-layout="spatial-stage-spotlight"', 'aria-roledescription="carousel"').replace('data-spring-physics="stiffness:280,damping:24"', '').replace('<canvas data-3d-stage="true" class="w-full"></canvas>', '<img class="w-full" src="/a.webp" alt="A"/><button role="tab">1</button><button role="tab">2</button><button role="tab">3</button><button>Next</button>')],
      ['missing scroll choreography', spatial3dHtml.replace('data-scroll-progress="0"', '').replace('new IntersectionObserver(()=>{});', '')],
      ['CSS-only nav transition', spatial3dHtml.replace('.glass-nav,.glass-card{', '.glass-nav a{transition:transform 200ms}.glass-nav,.glass-card{')]
    ];
    for (const [label, badHtml] of negMutations) {
      const res = auditModernFrontendUi(badHtml);
      assert.equal(res.passed, false, `Negative regression must reject ${label}`);
    }
    console.log('  ok   creative heroes, system theme & 6 UI/Motion negative regressions verified');

    console.log('PASS test_jonin_first_pass_ui_gate');
  } finally {
    rmSyncWithRetry(tmpRoot);
  }
}

runTests().catch((err) => {
  console.error('FAIL test_jonin_first_pass_ui_gate:', err);
  process.exit(1);
});
