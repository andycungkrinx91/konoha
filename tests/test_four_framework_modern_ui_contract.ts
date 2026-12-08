#!/usr/bin/env node
/**
 * Verification Suite: Unified 4-Framework Modern UI/UX Contract & Jonin Skill Parity + Playwright
 *
 * Verifies:
 * - Unified Modern UI/UX directives emitted consistently across Next.js 16.3, SvelteKit, Nuxt 4.3, and Angular 20+ Signals
 *   in both `build_from_text` and `build_from_source`
 * - Jonin skill SKILL.md pointer budget and full 4-framework UI/Motion reference parity
 * - Negative validation rejection for unsupported frameworks and out-of-range taste dials
 * - Live Playwright DOM verification of Glassmorphism, Unique Menu, Scroll Interactions, Interactive Hero Banner Carousel,
 *   reduced-motion fallback, and Konoha watermark with zero console/page errors
 */
'use strict';

require('./helpers/isolate_db.ts');

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const http: typeof import('node:http') = require('node:http');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { chromium } = require('playwright');
const { ensureChromiumOrSkip, handleChromiumLaunchFailure } = require('./helpers/playwright_preflight.ts');

const ROOT = path.resolve(__dirname, '..');
const { buildFromText, buildFromSource, CURATED_FONT_POOL } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'build_spec'));
const { compileGate1ActionPlan } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'gate1_plan_compiler'));
const { buildAgentContract } = require(path.join(ROOT, 'dist', 'src', 'agent_contract'));
const { buildOmpWorkflowAddendum } = require(path.join(ROOT, 'dist', 'src', 'omp_templates'));
const { buildPiWorkflowAddendum } = require(path.join(ROOT, 'dist', 'src', 'pi_workflow_mandate'));
const runtimeState = require(path.join(ROOT, 'dist', 'src', 'mcp', 'runtime_state'));
const { MAX_CONTENT_SIZE, smartTruncate } = require(path.join(ROOT, 'dist', 'src', 'mcp', 'skills_common'));

const FRAMEWORKS = [
  { id: 'nextjs', display: 'Next.js 16.3' },
  { id: 'sveltekit', display: 'SvelteKit' },
  { id: 'nuxt', display: 'Nuxt 4.3' },
  { id: 'angular', display: 'Angular 20+ Signals' }
] as const;

const REQUIRED_DIRECTIVE_TOKENS = [
  'jonin-skill/reference-style-design', '1300px', '333x303', '#0c0a0a', '#f4efec',
  '4-Gradient Color System', 'harmonious 4-stop / 4-color gradient', 'ambient canvas, mesh, hero, and accent surfaces', '4-color gradient',
  'Full Glassmorphism', 'backdrop-filter: blur(18px) saturate(180%)', 'translucent rgba surface tokens', '1px luminous hairline borders', 'specular highlight',
  'compact frosted-glass navigation bar or compact popover/command pill', '14px-16px nav items', 'ban oversized full-screen display-font menu overlays',
  '20+ font pool', 'light, dark, and system', 'docking bottom navigation', '3400ms', '1000ms cubic-bezier(.63,0,.22,1)', '4xx/5xx',
  'primary_glb_path', 'independent', '@jonin', '@chunin', '@yamanaka', 'backdrop-filter: blur', 'IntersectionObserver',
  'Interactive Hero Banner Carousel', 'aria-roledescription="carousel"', 'ArrowLeft/ArrowRight', 'md:hidden', 'ban hamburger toggle',
  'full-width edge-to-edge w-full', 'frameless transparent 3D', '--header-scrolled-bg', 'nested/inner cards', 'ban THREE.Clock', 'THREE.Timer or RAF delta', 'touch-action: none'
];

function buildShowcaseHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="generator" content="Build by konoha" />
  <title>Konoha 4-Framework Showcase Contract</title>
  <style>
    :root, [data-theme="dark"] {
      --bg-canvas: #0b1120;
      --bg-surface: #111a2e;
      --bg-glass: rgba(17, 26, 46, 0.72);
      --text-primary: #f8fafc;
      --text-muted: #cbd5e1;
      --border-hairline: rgba(248, 250, 252, 0.18);
      --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 16px 40px rgba(0, 0, 0, 0.28);
      --grad-1: #f59e0b;
      --grad-2: #f43f5e;
      --grad-3: #0ea5e9;
      --grad-4: #14b8a6;
      --grad-mesh: linear-gradient(135deg, var(--grad-1) 0%, var(--grad-2) 34%, var(--grad-3) 68%, var(--grad-4) 100%);
      --grad-ambient: radial-gradient(circle at 14% 18%, rgba(245, 158, 11, 0.22) 0%, transparent 48%), radial-gradient(circle at 86% 16%, rgba(244, 63, 94, 0.2) 0%, transparent 46%), radial-gradient(circle at 78% 82%, rgba(14, 165, 233, 0.2) 0%, transparent 52%), radial-gradient(circle at 18% 84%, rgba(20, 184, 166, 0.22) 0%, transparent 50%);
      --accent: #38bdf8;
    }
    [data-theme="light"] {
      --bg-canvas: #f4efec;
      --bg-surface: #ffffff;
      --bg-glass: rgba(255, 255, 255, 0.74);
      --text-primary: #0c0a0a;
      --text-muted: #475569;
      --border-hairline: rgba(12, 10, 10, 0.14);
      --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 14px 36px rgba(12, 10, 10, 0.1);
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background-color: var(--bg-canvas); background-image: var(--grad-ambient); color: var(--text-primary); min-height: 220vh; }
    .scroll-progress { position: fixed; inset: 0 0 auto 0; height: 4px; background: var(--grad-mesh); transform-origin: left center; transform: scaleX(0); z-index: 60; }
    .nav-shell { position: sticky; top: 0; z-index: 50; padding: 12px 20px; }
    .nav-capsule { max-width: 1120px; margin: 0 auto; display: flex; align-items: center; justify-content: space-between; padding: 12px 18px; border-radius: 16px; border: 1px solid transparent; transition: background-color 200ms ease, border-color 200ms ease; }
    .nav-shell.is-scrolled .nav-capsule { background: var(--bg-glass); backdrop-filter: blur(18px) saturate(180%); -webkit-backdrop-filter: blur(18px) saturate(180%); border-color: var(--border-hairline); box-shadow: var(--glass-specular); }
    .desktop-nav { display: flex; gap: 12px; }
    .desktop-nav a, .theme-btn { color: var(--text-primary); text-decoration: none; font-size: 15px; min-height: 44px; display: inline-flex; align-items: center; padding: 0 12px; }
    .theme-btn { background: var(--bg-glass); border: 1px solid var(--border-hairline); border-radius: 999px; cursor: pointer; }
    .hero-3d { position: relative; width: 100%; min-height: 440px; padding: 40px; display: flex; flex-direction: column; justify-content: flex-end; overflow: hidden; perspective: 1200px; transform-style: preserve-3d; border-radius: 0; }
    .hero-banner-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 0; display: block; }
    .hero-3d > :not(.hero-banner-img) { position: relative; z-index: 1; }
    .slide-3d { transform: perspective(1200px) rotateY(0deg) translateZ(0); transition: transform 360ms cubic-bezier(0.16, 1, 0.3, 1); }
    .bottom-dock { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(12px + env(safe-area-inset-bottom)); z-index: 65; display: flex; gap: 8px; padding: 6px 10px; border-radius: 999px; background: var(--bg-glass); backdrop-filter: blur(18px) saturate(180%); -webkit-backdrop-filter: blur(18px) saturate(180%); border: 1px solid var(--border-hairline); box-shadow: var(--glass-specular); }
    .bottom-dock a { min-height: 44px; display: inline-flex; align-items: center; padding: 0 12px; font-size: 14px; color: var(--text-primary); text-decoration: none; }
    .menu-toggle { display: none; min-width: 44px; min-height: 44px; background: var(--bg-glass); color: var(--text-primary); border: 1px solid var(--border-hairline); border-radius: 10px; padding: 0 12px; cursor: pointer; }
    .mobile-drawer { display: none; max-width: 20rem; margin: 8px 0 0 auto; padding: 10px; border-radius: 16px; font-size: 15px; background: var(--bg-glass); backdrop-filter: blur(18px) saturate(180%); -webkit-backdrop-filter: blur(18px) saturate(180%); border: 1px solid var(--border-hairline); box-shadow: var(--glass-specular); }
    .mobile-drawer.open { display: flex; flex-direction: column; gap: 8px; }
    @media (max-width: 760px) { .desktop-nav { display: none; } .menu-toggle { display: inline-flex; align-items: center; justify-content: center; } }
    .glass-card { background: var(--bg-glass); backdrop-filter: blur(18px) saturate(180%); -webkit-backdrop-filter: blur(18px) saturate(180%); border: 1px solid var(--border-hairline); box-shadow: var(--glass-specular); border-radius: 18px; padding: 28px; }
    main { width: 100%; margin: 0 0 24px; padding: 0 0 88px; display: grid; gap: 40px; }
    .feature-grid { max-width: 1120px; width: 100%; margin: 380px auto 0; padding: 0 20px; display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; }
    .controls { display: flex; justify-content: space-between; align-items: center; margin-top: 20px; gap: 12px; }
    .dots, .arrows { display: flex; gap: 8px; align-items: center; }
    .dot { width: 14px; height: 14px; border-radius: 999px; border: 1px solid var(--border-hairline); background: transparent; cursor: pointer; }
    .dot[aria-selected="true"] { background: var(--accent); }
    .ctrl-btn { min-width: 44px; min-height: 44px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--border-hairline); background: var(--bg-surface); color: var(--text-primary); cursor: pointer; }
    .feature-grid-placeholder { display: none; }
    .reveal-card { opacity: 0.25; transform: translateY(18px); transition: opacity 240ms ease, transform 240ms ease; }
    .reveal-card[data-revealed="true"] { opacity: 1; transform: translateY(0); }
    footer { max-width: 1120px; margin: 120px auto 40px; padding: 20px; color: var(--text-muted); border-top: 1px solid var(--border-hairline); }
    @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; } }
  </style>
</head>
<body>
  <div id="scroll-progress" class="scroll-progress" aria-hidden="true"></div>
  <header id="nav-shell" class="nav-shell">
    <div id="nav-capsule" class="nav-capsule">
      <a href="/" style="color: var(--text-primary); font-weight: 700; text-decoration: none;">Atelier Nova</a>
      <nav aria-label="Primary navigation" class="desktop-nav">
        <a href="#carousel">Showcase</a>
        <a href="#features">Highlights</a>
      </nav>
      <button id="theme-toggle" data-theme-toggle type="button" class="theme-btn" aria-pressed="false" aria-label="Toggle dark or light theme">Light mode</button>
      <button id="menu-toggle" type="button" class="menu-toggle" aria-expanded="false" aria-controls="mobile-drawer">Menu</button>
    </div>
    <nav id="mobile-drawer" aria-label="Mobile menu" class="mobile-drawer">
      <a href="#carousel" style="color: var(--text-primary);">Showcase</a>
      <a href="#features" style="color: var(--text-primary);">Highlights</a>
    </nav>
  </header>
  <main data-choreography="stagger:60ms">
    <section
      id="hero-carousel"
      class="glass-card hero-3d w-full"
      aria-roledescription="carousel"
      aria-label="Featured showcase highlights"
      tabindex="0"
      data-paused="false"
      data-active-index="0"
      data-spring-physics="stiffness:280,damping:24"
      data-layout-state="active"
    >
      <img class="hero-banner-img w-full" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" alt="Unified Spatial Craft hero banner" />
      <div id="slide-stage" class="slide-3d" aria-live="polite">
        <h1 id="slide-title">Unified Spatial Craft</h1>
        <p id="slide-summary" style="color: var(--text-muted);">Translucent layers paired with GPU-composited choreography.</p>
      </div>
      <div class="controls">
        <div role="tablist" aria-label="Slide selector" class="dots">
          <button type="button" role="tab" class="dot" data-slide-dot="0" aria-selected="true" aria-label="Slide 1"></button>
          <button type="button" role="tab" class="dot" data-slide-dot="1" aria-selected="false" aria-label="Slide 2"></button>
          <button type="button" role="tab" class="dot" data-slide-dot="2" aria-selected="false" aria-label="Slide 3"></button>
        </div>
        <div class="arrows">
          <button id="prev-slide" type="button" class="ctrl-btn" aria-label="Previous slide">Prev</button>
          <button id="next-slide" type="button" class="ctrl-btn" aria-label="Next slide">Next</button>
        </div>
      </div>
    </section>

    <section id="features" class="feature-grid">
      <article class="glass-card reveal-card" data-spring-physics="stiffness:280,damping:24" data-revealed="false"><h2>Glass Layers</h2><p>Accessible frosted contrast.</p></article>
      <article class="glass-card reveal-card" data-spring-physics="stiffness:280,damping:24" data-revealed="false"><h2>Scroll Physics</h2><p>Zero-CLS reveal transitions.</p></article>
    </section>
  </main>
  <footer><span>Build by konoha</span></footer>
  <nav id="bottom-dock" data-bottom-dock aria-label="Bottom quick navigation" class="bottom-dock">
    <a href="#hero-carousel">Hero</a>
    <a href="#features">Features</a>
  </nav>
  <script>
    const rootEl = document.documentElement;
    const savedTheme = localStorage.getItem('konoha-theme') === 'light' ? 'light' : 'dark';
    rootEl.setAttribute('data-theme', savedTheme);
    const themeToggleBtn = document.getElementById('theme-toggle');
    themeToggleBtn.addEventListener('click', () => {
      const next = rootEl.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      rootEl.setAttribute('data-theme', next);
      localStorage.setItem('konoha-theme', next);
      themeToggleBtn.setAttribute('aria-pressed', next === 'light' ? 'true' : 'false');
      themeToggleBtn.textContent = next === 'dark' ? 'Light mode' : 'Dark mode';
    });
    const slides = [
      { title: 'Unified Spatial Craft', summary: 'Translucent layers paired with GPU-composited choreography.' },
      { title: 'Scroll Narrative Motion', summary: 'IntersectionObserver reveals and smooth progress cues.' },
      { title: 'Accessible Keyboard Stage', summary: 'Arrow navigation, dots, touch swipe, and focus pause.' }
    ];
    let index = 0;
    let touchX = null;
    const carousel = document.getElementById('hero-carousel');
    const titleEl = document.getElementById('slide-title');
    const summaryEl = document.getElementById('slide-summary');
    const dots = Array.from(document.querySelectorAll('[data-slide-dot]'));
    function renderSlide(nextIdx) {
      index = ((nextIdx % slides.length) + slides.length) % slides.length;
      carousel.setAttribute('data-active-index', String(index));
      titleEl.textContent = slides[index].title;
      summaryEl.textContent = slides[index].summary;
      dots.forEach((d, idx) => d.setAttribute('aria-selected', idx === index ? 'true' : 'false'));
    }
    document.getElementById('next-slide').addEventListener('click', () => renderSlide(index + 1));
    document.getElementById('prev-slide').addEventListener('click', () => renderSlide(index - 1));
    dots.forEach((d, idx) => d.addEventListener('click', () => renderSlide(idx)));
    carousel.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowRight') { ev.preventDefault(); renderSlide(index + 1); }
      else if (ev.key === 'ArrowLeft') { ev.preventDefault(); renderSlide(index - 1); }
    });
    const setPaused = (val) => carousel.setAttribute('data-paused', val ? 'true' : 'false');
    carousel.addEventListener('mouseenter', () => setPaused(true));
    carousel.addEventListener('mouseleave', () => setPaused(false));
    carousel.addEventListener('focusin', () => setPaused(true));
    carousel.addEventListener('focusout', () => setPaused(false));
    carousel.addEventListener('touchstart', (e) => { touchX = e.touches && e.touches[0] ? e.touches[0].clientX : null; }, { passive: true });
    carousel.addEventListener('touchend', (e) => {
      if (touchX === null) return;
      const endX = e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientX : touchX;
      const dx = endX - touchX;
      if (Math.abs(dx) > 35) renderSlide(index + (dx < 0 ? 1 : -1));
      touchX = null;
    });
    const menuBtn = document.getElementById('menu-toggle');
    const drawer = document.getElementById('mobile-drawer');
    menuBtn.addEventListener('click', () => {
      const next = menuBtn.getAttribute('aria-expanded') !== 'true';
      menuBtn.setAttribute('aria-expanded', String(next));
      drawer.classList.toggle('open', next);
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && drawer.classList.contains('open')) {
        menuBtn.setAttribute('aria-expanded', 'false');
        drawer.classList.remove('open');
      }
    });
    const navShell = document.getElementById('nav-shell');
    const progressEl = document.getElementById('scroll-progress');
    function onScroll() {
      const maxY = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const ratio = Math.min(1, Math.max(0, window.scrollY / maxY));
      navShell.classList.toggle('is-scrolled', window.scrollY > 18);
      progressEl.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
      progressEl.setAttribute('data-progress', ratio.toFixed(4));
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) entry.target.setAttribute('data-revealed', 'true');
      }
    }, { threshold: 0.1 });
    document.querySelectorAll('.reveal-card').forEach((card) => io.observe(card));
  </script>
</body>
</html>`;
}

function verifyBuildSpecContracts(): void {
  const prevRoot = runtimeState.getWorkspaceRoot();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_4fw_contract_'));
  try {
    runtimeState.setWorkspaceRoot(tmpDir);
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<!doctype html><html><body><h1>Atelier</h1></body></html>', 'utf8');

    for (const fw of FRAMEWORKS) {
      const textRaw = buildFromText(`atelier-${fw.id}`, 'Modern creative studio portal with interactive highlights.', fw.id);
      assert.ok(Buffer.byteLength(textRaw, 'utf8') < 25000, `buildFromText(${fw.id}) payload must be < 25000 bytes`);
      const textSpec = JSON.parse(textRaw);
      assert.equal(textSpec.status, 'success', `buildFromText failed for ${fw.id}`);
      assert.equal(textSpec.framework_display, fw.display, `Display mismatch for ${fw.id}`);
      assert.ok(textSpec.required_skills.includes('jonin-skill/reference-style-design'), `Missing reference-style-design for ${fw.id}`);
      assert.deepEqual(textSpec.collaboration_contract.required_agents, ['jonin', 'chunin', 'yamanaka']);
      assert.equal(textSpec.chunin_pkg_check_required, true);
      assert.equal(textSpec.yamanaka_3d_handoff_required, true);
      const textDirJoined = (textSpec.directives || []).join('\n');
      for (const token of REQUIRED_DIRECTIVE_TOKENS) {
        assert.ok(textDirJoined.includes(token), `buildFromText(${fw.id}) missing directive token: ${token}`);
      }
      assert.equal(textSpec.design_tokens.glass_surface, 'backdrop-filter: blur(18px) saturate(180%)');
      assert.ok(String(textSpec.design_tokens.glass_background_dark || '').includes('rgba('));
      assert.ok(String(textSpec.design_tokens.glass_background_light || '').includes('rgba('));
      assert.ok(String(textSpec.design_tokens.glass_border || '').includes('1px solid'));
      assert.ok(String(textSpec.design_tokens.glass_specular_highlight || '').includes('inset 0 1px 0'));
      assert.equal(textSpec.design_tokens.carousel_role, 'aria-roledescription="carousel"');
      assert.deepEqual(textSpec.design_tokens.theme_modes, ['light', 'dark', 'system']);
      assert.equal(textSpec.design_tokens.container_max_width, '1300px');
      assert.equal(textSpec.design_tokens.hover_scale, 1.07);
      assert.equal(textSpec.design_tokens.hero_slide_interval_ms, 3400);
      assert.equal(textSpec.design_tokens.hero_min_slides, 4);
      assert.equal(textSpec.design_tokens.primary_glb_path, null);
      assert.equal(textSpec.design_tokens.glb_3d_contract.scroll_driven, true);
      assert.equal(textSpec.design_tokens.verified_npm_baseline.next, '16.5.0');
      assert.equal(textSpec.design_tokens.verified_npm_baseline.three, '0.187.0');
      assert.equal(textSpec.design_tokens.gradient_palette.colors.length, 4);
      assert.ok(String(textSpec.design_tokens.gradient_palette.css_mesh_gradient || '').includes('radial-gradient'));
      assert.ok(String(textSpec.design_tokens.gradient_palette.css_variables?.['--grad-1'] || '').startsWith('#'));
      assert.ok(String(textSpec.design_tokens.gradient_palette.css_variables?.['--grad-4'] || '').startsWith('#'));
      assert.ok(String(textSpec.design_tokens.gradient_palette.css_tokens_block || '').includes('--grad-mesh'));

      const srcRaw = buildFromSource(`source-${fw.id}`, tmpDir, fw.id);
      assert.ok(Buffer.byteLength(srcRaw, 'utf8') < 25000, `buildFromSource(${fw.id}) payload must be < 25000 bytes`);
      const srcSpec = JSON.parse(srcRaw);
      assert.equal(srcSpec.status, 'success', `buildFromSource failed for ${fw.id}`);
      assert.equal(srcSpec.framework_display, fw.display, `Source display mismatch for ${fw.id}`);
      assert.equal(srcSpec.design_tokens.glass_surface, 'backdrop-filter: blur(18px) saturate(180%)');
      assert.equal(srcSpec.design_tokens.gradient_palette.colors.length, 4);
      assert.ok(String(srcSpec.design_tokens.gradient_palette.css_mesh_gradient || '').includes('radial-gradient'));
      assert.ok(srcSpec.required_skills.includes('jonin-skill/reference-style-design'), `Source missing reference-style-design for ${fw.id}`);
      assert.deepEqual(srcSpec.collaboration_contract.required_agents, ['jonin', 'chunin', 'yamanaka']);
      const srcDirJoined = (srcSpec.directives || []).join('\n');
      for (const token of REQUIRED_DIRECTIVE_TOKENS) {
        assert.ok(srcDirJoined.includes(token), `buildFromSource(${fw.id}) missing directive token: ${token}`);
      }
    }

    assert.ok(Array.isArray(CURATED_FONT_POOL) && CURATED_FONT_POOL.length >= 20, 'Curated font pool must contain 20+ pairings');
    const seenGradients = new Set<string>();
    const seenFonts = new Set<string>();
    for (let i = 0; i < 12; i += 1) {
      const sample = JSON.parse(buildFromText(`sample-${i}`, 'Kinetic 3D gallery showcase', 'sveltekit'));
      seenGradients.add(String(sample.design_tokens?.gradient_palette?.css_gradient || ''));
      seenFonts.add(String(sample.design_tokens?.font_pair?.id || ''));
    }
    assert.ok(seenGradients.size >= 4, `Expected randomized 4-color gradients per build, got ${seenGradients.size}`);
    assert.ok(seenFonts.size >= 2, `Expected randomized font picks across 20+ pool, got ${seenFonts.size}`);

    const badFw = JSON.parse(buildFromText('bad-fw', 'Test showcase', 'unknown-fw'));
    assert.ok(String(badFw.error || '').includes('framework must be one of'), 'Unsupported framework must reject cleanly');
    const badDials = JSON.parse(buildFromText('bad-dials', 'Test showcase', 'sveltekit', null, { motion_intensity: 0 }));
    assert.ok(String(badDials.error || '').includes('motion_intensity'), 'Out-of-range taste dial must reject cleanly');
  } finally {
    runtimeState.setWorkspaceRoot(prevRoot);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function verifyJoninSkillParity(): void {
  const skillDir = path.join(ROOT, 'src', 'templates', 'skills', 'jonin-skill');
  const entry = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
  assert.ok(entry.includes('saturate(180%)') && entry.includes('inset 0 1px 0'), 'jonin-skill/SKILL.md must enforce full glassmorphism');
  assert.ok(entry.includes('--grad-1') && entry.includes('--grad-ambient'), 'jonin-skill/SKILL.md must enforce 4-gradient tokens');
  const digest = smartTruncate(entry, MAX_CONTENT_SIZE, 'jonin-skill');
  assert.equal(digest.truncated, false, `jonin-skill/SKILL.md must stay under ${MAX_CONTENT_SIZE} B pointer budget`);

  const parityFiles = [
    'references/reference-style-design.md',
    'references/nextjs-ui-expert.md',
    'references/svelte-ui-expert.md',
    'references/nuxt-ui-expert.md',
    'references/angular-ui-expert.md',
    'references/motion-nextjs.md',
    'references/motion-svelte.md',
    'references/motion-nuxt.md',
    'references/motion-angular.md',
    'references/design-system-architect.md',
    'references/build-directives-manifest.md'
  ];

  for (const rel of parityFiles) {
    const abs = path.join(skillDir, rel);
    const body = fs.readFileSync(abs, 'utf8');
    const lines = body.split('\n').length;
    assert.ok(lines >= 120 && lines <= 700, `${rel} must be comprehensive and <= 700 lines (got ${lines})`);
    assert.equal(body.includes('Build by Konoha'), false, `${rel} must use lowercase Build by konoha only`);
    assert.equal(/from\s+['"]lucide-/.test(body), false, `${rel} must never endorse Lucide imports`);
  }

  for (const uiRel of [
    'references/nextjs-ui-expert.md',
    'references/svelte-ui-expert.md',
    'references/nuxt-ui-expert.md',
    'references/angular-ui-expert.md'
  ]) {
    const body = fs.readFileSync(path.join(skillDir, uiRel), 'utf8');
    for (const marker of ['backdrop-filter: blur', 'saturate(180%)', 'inset 0 1px 0', '--grad-1', '--grad-4', '--grad-ambient', '14px-16px', 'oversized full-screen display-font menu overlays', 'aria-roledescription="carousel"', 'ArrowRight', 'prefers-reduced-motion', 'Build by konoha', 'konoha dev', '1300px', 'localStorage', 'primary_glb_path', '3400', '404', 'data-theme-toggle', 'data-bottom-dock', 'perspective: 1200px', '--header-scrolled-bg', 'THREE.Clock', 'touch-action: none', 'nested/inner cards']) {
      assert.ok(body.includes(marker), `${uiRel} missing required parity marker: ${marker}`);
    }
  }
  for (const codeRel of [
    'references/nextjs-code-expert.md',
    'references/svelte-code-expert.md',
    'references/nuxt-code-expert.md',
    'references/angular-code-expert.md',
    'references/reference-style-design.md'
  ]) {
    const body = fs.readFileSync(path.join(skillDir, codeRel), 'utf8');
    for (const marker of ['--grad-1', '--grad-4', '--grad-ambient', 'saturate(180%)', 'inset 0 1px 0']) {
      assert.ok(body.includes(marker), `${codeRel} missing 4-gradient/full-glass marker: ${marker}`);
    }
    assert.equal(body.includes('linear-gradient(135deg, #4f46e5, #06b6d4)'), false, `${codeRel} must not keep 2-stop gradient`);
  }

  for (const motionRel of [
    'references/motion-nextjs.md',
    'references/motion-svelte.md',
    'references/motion-nuxt.md',
    'references/motion-angular.md'
  ]) {
    const body = fs.readFileSync(path.join(skillDir, motionRel), 'utf8');
    for (const marker of ['prefers-reduced-motion', 'aria-roledescription="carousel"', 'ArrowRight', 'Prev']) {
      assert.ok(body.includes(marker), `${motionRel} missing motion/carousel contract marker: ${marker}`);
    }
  }
  for (const fwExpert of [
    'references/nextjs-ui-expert.md',
    'references/svelte-ui-expert.md',
    'references/nuxt-ui-expert.md',
    'references/angular-ui-expert.md'
  ]) {
    const body = fs.readFileSync(path.join(skillDir, fwExpert), 'utf8');
    assert.equal(/mobile-drawer|menu-trigger|drawerOpen/.test(body), false, `${fwExpert} must not retain deprecated hamburger drawer`);
    assert.ok(body.includes("'system'") && body.includes('data-theme-toggle'), `${fwExpert} must support 3-mode light/dark/system toggle`);
    assert.ok(body.includes('md:hidden') || body.includes('min-width: 768px'), `${fwExpert} must scope bottom dock to mobile`);
  }
}

async function verifyPlaywrightUiContract(): Promise<void> {
  if (!(await ensureChromiumOrSkip(__filename))) return;

  const html = buildShowcaseHtml();
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  let browser: import('playwright').Browser | null = null;

  try {
    let launchedBrowser: import('playwright').Browser;
    try {
      launchedBrowser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    } catch (err) {
      handleChromiumLaunchFailure(__filename, err);
      return;
    }
    browser = launchedBrowser;

    const ctx = await launchedBrowser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
    const page = await ctx.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    const generatorMeta = await page.locator('meta[name="generator"]').getAttribute('content');
    assert.equal(generatorMeta, 'Build by konoha');
    await page.getByText('Build by konoha').waitFor({ state: 'visible' });

    const hero = page.locator('#hero-carousel');
    assert.equal(await hero.getAttribute('aria-roledescription'), 'carousel');
    await page.locator('#next-slide').click();
    assert.equal(await page.locator('#slide-title').innerText(), 'Scroll Narrative Motion');
    await page.locator('#prev-slide').click();
    assert.equal(await page.locator('#slide-title').innerText(), 'Unified Spatial Craft');
    await page.locator('[data-slide-dot="2"]').click();
    assert.equal(await page.locator('#slide-title').innerText(), 'Accessible Keyboard Stage');

    await hero.evaluate((el) => {
      el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [new Touch({ identifier: 1, target: el, clientX: 280, clientY: 120 })] }));
      el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [new Touch({ identifier: 1, target: el, clientX: 120, clientY: 120 })] }));
    });
    assert.equal(await page.locator('#slide-title').innerText(), 'Unified Spatial Craft', 'Left touch swipe must advance carousel slide');

    await hero.focus();
    assert.equal(await hero.getAttribute('data-paused'), 'true', 'Focusing carousel must pause autoplay');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.locator('#slide-title').innerText(), 'Accessible Keyboard Stage');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('#slide-title').innerText(), 'Unified Spatial Craft');

    await hero.hover();
    assert.equal(await hero.getAttribute('data-paused'), 'true', 'Hovering carousel must pause autoplay');
    await page.locator('footer').hover();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    assert.equal(await hero.getAttribute('data-paused'), 'false', 'Blur + mouseleave must resume autoplay flag');

    await page.evaluate(() => window.scrollTo(0, 750));
    await page.waitForTimeout(200);
    const isScrolled = await page.locator('#nav-shell').evaluate((el) => el.classList.contains('is-scrolled'));
    assert.equal(isScrolled, true, 'Scrolling must activate sticky glass nav styling');
    const capsuleFilter = await page.locator('#nav-capsule').evaluate((el) => getComputedStyle(el).backdropFilter);
    assert.ok(capsuleFilter.includes('blur') && capsuleFilter.includes('saturate'), `Expected Full Glassmorphism blur+saturate on sticky nav capsule, got: ${capsuleFilter}`);
    const scrollProgressVal = Number(await page.locator('#scroll-progress').getAttribute('data-progress') || '0');
    assert.ok(scrollProgressVal > 0.25, `Scroll progress meter must advance on scroll, got ${scrollProgressVal}`);
    assert.equal(await page.locator('.reveal-card').first().getAttribute('data-revealed'), 'true', 'Scroll reveal must trigger on visible cards');

    await page.setViewportSize({ width: 375, height: 760 });
    await page.locator('#menu-toggle').click();
    assert.equal(await page.locator('#menu-toggle').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#menu-toggle').getAttribute('aria-expanded'), 'false');

    const bgBeforeToggle = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await page.locator('#theme-toggle').click();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');
    const bgAfterToggle = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.notEqual(bgBeforeToggle, bgAfterToggle, 'Dark/Light toggle must update rendered CSS surface variables');
    await page.locator('#theme-toggle').click();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');

    const dockStyle = await page.locator('#bottom-dock').evaluate((el) => {
      const s = getComputedStyle(el);
      return { position: s.position, filter: s.backdropFilter, height: el.getBoundingClientRect().height };
    });
    assert.equal(dockStyle.position, 'fixed', 'Bottom menu dock must stay fixed');
    assert.ok(dockStyle.filter.includes('blur') && dockStyle.filter.includes('saturate'), 'Bottom menu dock must use frosted glass blur+saturate');
    assert.ok(dockStyle.height >= 44, 'Bottom menu dock must satisfy >=44px height');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const reducedActive = await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    assert.equal(reducedActive, true);
    assert.deepEqual(consoleErrors, [], `Unexpected console error(s): ${consoleErrors.join(' | ')}`);
    assert.deepEqual(pageErrors, [], `Unexpected pageerror(s): ${pageErrors.join(' | ')}`);

    // Live Playwright monitor must also fail on blocked Three.js / Next.js deprecation console.warn messages
    const { verifyInteractiveExperienceWithPlaywright } = require(
      path.join(path.resolve(__dirname, '..'), 'dist', 'src', 'workflow', 'jonin-builder', 'live_browser_monitor.js')
    );
    const warnServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><script>console.warn("THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.");console.warn("THREE.WebGLShadowMap: PCFSoftShadowMap has been removed. Using PCFShadowMap instead.");</script></body></html>');
    });
    await new Promise<void>((resolve) => warnServer.listen(0, '127.0.0.1', () => resolve()));
    try {
      const warnAddr = warnServer.address();
      const warnPort = typeof warnAddr === 'object' && warnAddr ? warnAddr.port : 0;
      const warnRes = await verifyInteractiveExperienceWithPlaywright(`http://127.0.0.1:${warnPort}/`, { headless: true });
      assert.equal(warnRes.passed, false, 'Blocked console.warn deprecations must fail verifyInteractiveExperienceWithPlaywright');
      assert.ok(Array.isArray(warnRes.console_warnings) && warnRes.console_warnings.length >= 2, 'Expected recorded deprecation console_warnings');
      assert.ok(Array.isArray(warnRes.console_errors) && warnRes.console_errors.length >= 2, 'Expected blocked warnings promoted to console_errors');
    } finally {
      await new Promise<void>((resolve) => warnServer.close(() => resolve()));
    }
    console.log('✓ Playwright verified Glassmorphism, Unique Nav, Scroll Interactions, Interactive Hero Banner Carousel, reduced-motion, and watermark');
  } finally {
    if (browser) {
      await browser.close().catch((err: unknown) => console.warn('Browser close error:', err));
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function verifyGate1AndContractEnforcement(): void {
  for (const fw of FRAMEWORKS) {
    const compiled = compileGate1ActionPlan({
      prompt: `Build a studio showcase website using ${fw.id}`,
      selectedAgent: 'jonin'
    });
    assert.ok(compiled.planMarkdown.includes('4-gradient color system'), `Gate 1 (${fw.id}) missing 4-gradient color system`);
    assert.ok(compiled.planMarkdown.includes('Full Glassmorphism'), `Gate 1 (${fw.id}) missing Full Glassmorphism`);
    assert.ok(compiled.planMarkdown.includes('saturate(180%)'), `Gate 1 (${fw.id}) missing blur+saturate spec`);
  }
  const fullContract = buildAgentContract({ client: 'antigravity' });
  assert.ok(fullContract.includes('4-gradient color system') && fullContract.includes('full glassmorphism'), 'agent_contract must enforce 4-gradient & full glassmorphism');
  const ompAdd = buildOmpWorkflowAddendum();
  assert.ok(ompAdd.includes('4-gradient color system') && ompAdd.includes('full glassmorphism'), 'omp_templates must enforce 4-gradient & full glassmorphism');
  const piAdd = buildPiWorkflowAddendum();
  assert.ok(piAdd.includes('4-gradient color system') && piAdd.includes('full glassmorphism'), 'pi_workflow_mandate must enforce 4-gradient & full glassmorphism');
}

function verifyModernUiAuditGate(): void {
  const { auditModernFrontendUi, inspectRenderedHtml } = require(
    path.join(path.resolve(__dirname, '..'), 'dist', 'src', 'workflow', 'jonin-builder', 'live_browser_monitor.js')
  );
  const uglyHtml = '<!doctype html><html><head><title>Plain Store</title></head><body class="bg-white text-zinc-950"><header><nav><a href="/shop">Shop</a></nav></header><img src="https://picsum.photos/seed/hero/1200/900"/></body></html>';
  const uglyAudit = auditModernFrontendUi(uglyHtml);
  assert.equal(uglyAudit.passed, false, 'Ugly generic picsum.photos + flat shell must fail auditModernFrontendUi');
  assert.equal(uglyAudit.placeholder_images_detected, true);
  assert.ok(uglyAudit.issues.length >= 5);

  // Reject flat single-color canvas, 2-stop gradient, and partial glassmorphism missing saturate, border, or specular inset
  const flatNoGradientHtml = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="generator" content="Build by konoha"/><style>body{background:#0c0a0a}.glass{background:rgba(18,15,16,0.68);backdrop-filter:blur(18px) saturate(180%);border:1px solid rgba(244,239,236,0.18);box-shadow:inset 0 1px 0 rgba(255,255,255,0.22)}@media(prefers-reduced-motion:reduce){*{animation:none}}</style></head><body><div role="progressbar" data-scroll-progress="0"></div><nav aria-label="Primary" class="glass rounded-full"><a href="/">Home</a></nav><section aria-roledescription="carousel" class="glass" data-reveal="up"><img src="/assets/brand-hero.webp"/></section><footer>Build by konoha</footer></body></html>';
  assert.equal(auditModernFrontendUi(flatNoGradientHtml).checks.four_gradient_color_system, false, 'Flat single-color canvas must fail 4-gradient check');

  const twoStopPartialHtml = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="generator" content="Build by konoha"/><style>body{background:linear-gradient(135deg,#4f46e5,#06b6d4)}.glass{backdrop-filter:blur(14px)}@media(prefers-reduced-motion:reduce){*{animation:none}}</style></head><body><div role="progressbar" data-scroll-progress="0"></div><nav aria-label="Primary" class="rounded-full"><a href="/">Home</a></nav><section aria-roledescription="carousel" class="glass" data-reveal="up"><img src="/assets/brand-hero.webp"/></section><footer>Build by konoha</footer></body></html>';
  const partialAudit = auditModernFrontendUi(twoStopPartialHtml);
  assert.equal(partialAudit.passed, false, '2-stop gradient + partial blur-only glass must fail auditModernFrontendUi');
  assert.equal(partialAudit.checks.four_gradient_color_system, false);
  assert.equal(partialAudit.checks.glassmorphism_surface, false);

  const missingSpecularHtml = '<!doctype html><html><head><style>body{background:linear-gradient(135deg,#f59e0b,#f43f5e,#0ea5e9,#14b8a6)}.glass{background:rgba(18,15,16,0.68);backdrop-filter:blur(18px) saturate(180%);border:1px solid rgba(244,239,236,0.18)}@media(prefers-reduced-motion:reduce){*{animation:none}}</style></head><body><div role="progressbar"></div><nav aria-label="Primary"><a href="/">Home</a></nav><section aria-roledescription="carousel" class="w-full"><img src="/assets/brand.webp"/></section><footer>Build by konoha</footer></body></html>';
  assert.equal(auditModernFrontendUi(missingSpecularHtml).checks.glassmorphism_surface, false, 'Glass missing specular inset inner-glow must fail');

  const missingBorderHtml = '<!doctype html><html><head><style>body{background:linear-gradient(135deg,#f59e0b,#f43f5e,#0ea5e9,#14b8a6)}.glass{background:rgba(18,15,16,0.68);backdrop-filter:blur(18px) saturate(180%);box-shadow:inset 0 1px 0 rgba(255,255,255,0.22)}@media(prefers-reduced-motion:reduce){*{animation:none}}</style></head><body><div role="progressbar"></div><nav aria-label="Primary"><a href="/">Home</a></nav><section aria-roledescription="carousel" class="w-full"><img src="/assets/brand.webp"/></section><footer>Build by konoha</footer></body></html>';
  assert.equal(auditModernFrontendUi(missingBorderHtml).checks.glassmorphism_surface, false, 'Glass missing 1px luminous hairline border must fail');

  const css4ModernHtml = '<!doctype html><html><head><style>:root,[data-theme="dark"]{--grad-1:#f59e0b;--grad-2:#f43f5e;--grad-3:#0ea5e9;--grad-4:#14b8a6;--grad-mesh:conic-gradient(from 90deg,#f59e0b,#f43f5e,#0ea5e9,#14b8a6);--bg:rgba(18,15,16,0.68)}[data-theme="light"]{--bg:rgba(255,255,255,0.72)}body{background:conic-gradient(from 90deg,#f59e0b,#f43f5e,#0ea5e9,#14b8a6)}.glass,.card{background:rgb(18 15 16 / 0.68);backdrop-filter:blur(18px) saturate(180%);border:1px solid rgba(244,239,236,0.18);box-shadow:inset 0 1px 0 rgba(255,255,255,0.22)}.hero-3d{width:100%;perspective:1200px;transition:transform 300ms}.bottom-dock{position:fixed;bottom:12px;padding-bottom:env(safe-area-inset-bottom);backdrop-filter:blur(18px) saturate(180%)}@media(prefers-reduced-motion:reduce){*{animation:none}}</style></head><body><div role="progressbar" data-scroll-progress="0"></div><nav aria-label="Primary" class="glass"><a href="/">Home</a><button data-theme-toggle aria-label="Toggle theme" onclick="localStorage.setItem(\'t\',\'light\');document.documentElement.dataset.theme=\'light\'">Mode</button></nav><section aria-roledescription="carousel" class="hero-3d w-full" data-spring-physics="stiffness:280,damping:24" data-choreography="stagger:60ms" data-layout-state="ready"><button role="tab">1</button><button role="tab">2</button><button role="tab">3</button><button aria-label="Next slide">Next</button><img class="w-full" src="/assets/brand.webp"/></section><nav data-bottom-dock class="bottom-dock glass" style="min-height:44px"><a href="#a">A</a><a href="#b">B</a></nav><script>new IntersectionObserver(()=>{});</script><footer>Build by konoha</footer></body></html>';
  assert.equal(auditModernFrontendUi(css4ModernHtml).passed, true, 'CSS Color 4 rgb(r g b / alpha) + 4-stop conic-gradient + all gates must pass');

  // Reject purple colors across CSS/Tailwind, SVG-only boxed hero placeholders, and CSS-only motion effects
  const purpleUiHtml = css4ModernHtml.replace('#0ea5e9', '#6366f1');
  const purpleAudit = auditModernFrontendUi(purpleUiHtml);
  assert.equal(purpleAudit.passed, false, 'Purple/indigo hex token #6366f1 must fail auditModernFrontendUi');
  assert.equal(purpleAudit.checks.no_purple_palette, false);

  const svgBoxHeroHtml = css4ModernHtml.replace('<img class="w-full" src="/assets/brand.webp"/>', '<svg viewBox="0 0 120 80"><rect width="120" height="80"/></svg>');
  const svgBoxAudit = auditModernFrontendUi(svgBoxHeroHtml);
  assert.equal(svgBoxAudit.passed, false, 'SVG-only placeholder hero without full-width <img> must fail');
  assert.equal(svgBoxAudit.checks.interactive_hero_carousel, false);
  assert.equal(svgBoxAudit.checks.full_width_hero_image, false);

  const cssOnlyMotionHtml = css4ModernHtml
    .replace('data-spring-physics="stiffness:280,damping:24"', '')
    .replace('data-choreography="stagger:60ms"', '')
    .replace('data-layout-state="ready"', '');
  const cssOnlyAudit = auditModernFrontendUi(cssOnlyMotionHtml);
  assert.equal(cssOnlyAudit.passed, false, 'CSS-only effects without full Motion choreography must fail');
  assert.equal(cssOnlyAudit.checks.motion_or_scroll_effects, false);

  const commentMotionHtml = cssOnlyMotionHtml.replace('<section ', '<section data-spring-physics="" ').replace('</body>', '<p>Flip view</p><script>/* spring stagger */\n// type: "spring" inView()\nwindow.scroll(0, 120);</script></body>');
  assert.equal(auditModernFrontendUi(commentMotionHtml).checks.motion_or_scroll_effects, false, 'Comment-only motion / window.scroll / empty attr cheat must fail');

  const boxedMaxWClassHtml = css4ModernHtml.replace('class="hero-3d w-full"', 'class="hero-3d w-full max-w-[680px]"');
  assert.equal(auditModernFrontendUi(boxedMaxWClassHtml).checks.full_width_hero_image, false, 'Boxed max-w-[680px] hero wrapper must fail even with w-full');

  const thumbPlusSvgHeroHtml = css4ModernHtml.replace('<img class="w-full" src="/assets/brand.webp"/>', '<img class="w-12 h-12 thumbnail" src="/assets/thumb.png" alt="thumb"/><svg viewBox="0 0 120 80"><rect width="120" height="80"/></svg>');
  assert.equal(auditModernFrontendUi(thumbPlusSvgHeroHtml).checks.full_width_hero_image, false, 'Tiny w-12 thumbnail + SVG placeholder hero must fail');
  const tinyNonIconPlusLargeSvg = css4ModernHtml.replace('<img class="w-full" src="/assets/brand.webp"/>', '<img width="48" height="48" src="/assets/badge.webp" alt="Photo"/><svg viewBox="0 0 800 400"><rect width="800" height="400"/></svg>');
  assert.equal(auditModernFrontendUi(tinyNonIconPlusLargeSvg).checks.full_width_hero_image, false, 'Tiny non-icon 48x48 img + large SVG hero must fail');
  for (const cls of ['container w-full', 'w-[680px]', 'max-w-[720px]']) {
    assert.equal(auditModernFrontendUi(css4ModernHtml.replace('class="hero-3d w-full"', `class="hero-3d ${cls}"`)).checks.full_width_hero_image, false, `Narrow hero class "${cls}" must fail`);
  }
  assert.equal(auditModernFrontendUi(css4ModernHtml.replace('class="hero-3d w-full"', 'class="hero-3d w-full" style="max-width:720px"')).checks.full_width_hero_image, false, 'Inline max-width:720px hero must fail');

  // Reject oversized full-screen display-font menu overlays (Silva. regression)
  const oversizedTwNavHtml = '<!doctype html><html><head><style>:root{--grad-1:#f59e0b;--grad-2:#f43f5e;--grad-3:#0ea5e9;--grad-4:#14b8a6;--grad-ambient:radial-gradient(circle at 14% 18%,rgba(245,158,11,0.24) 0%,transparent 48%)}body{background:var(--grad-ambient)}.glass{background:rgba(18,15,16,0.68);backdrop-filter:blur(18px) saturate(180%);border:1px solid rgba(244,239,236,0.18);box-shadow:inset 0 1px 0 rgba(255,255,255,0.22)}@media(prefers-reduced-motion:reduce){*{animation:none}}</style></head><body><div role="progressbar"></div><nav aria-label="Primary" class="glass fixed inset-0 h-screen flex flex-col justify-center"><a class="font-serif text-4xl" href="/shop">Shop</a><a class="font-serif text-4xl" href="/dresses">Dresses</a></nav><section aria-roledescription="carousel"><img src="/assets/brand.webp"/></section><footer>Build by konoha</footer></body></html>';
  const oversizedTwAudit = auditModernFrontendUi(oversizedTwNavHtml);
  assert.equal(oversizedTwAudit.passed, false, 'Oversized full-screen display-font nav overlay must fail');
  assert.equal(oversizedTwAudit.checks.modern_navigation, false);
  assert.ok(oversizedTwAudit.issues.some((msg: string) => msg.includes('oversized full-screen')));

  const oversizedCssNavHtml = '<!doctype html><html><head><style>:root{--grad-1:#f59e0b;--grad-2:#f43f5e;--grad-3:#0ea5e9;--grad-4:#14b8a6;--grad-ambient:radial-gradient(circle at 14% 18%,rgba(245,158,11,0.24) 0%,transparent 48%)}.glass{background:rgba(18,15,16,0.68);backdrop-filter:blur(18px) saturate(180%);border:1px solid rgba(244,239,236,0.18);box-shadow:inset 0 1px 0 rgba(255,255,255,0.22)}.nav-overlay{position:fixed;inset:0;height:100vh}.nav-overlay a{font-size:2.25rem}@media(prefers-reduced-motion:reduce){*{animation:none}}</style></head><body><div role="progressbar"></div><nav aria-label="Primary" class="glass nav-overlay"><a href="/shop">Shop</a></nav><section aria-roledescription="carousel"><img src="/assets/brand.webp"/></section><footer>Build by konoha</footer></body></html>';
  assert.equal(auditModernFrontendUi(oversizedCssNavHtml).checks.modern_navigation, false, 'CSS inset:0 / 100vh / >=24px nav overlay must fail');

  const uglyInspect = inspectRenderedHtml(uglyHtml, undefined, { requireModernUi: true });
  assert.equal(uglyInspect.passed, false, 'inspectRenderedHtml({ requireModernUi: true }) must reject ugly generic pages');

  const modernHtml = buildShowcaseHtml();
  const modernAudit = auditModernFrontendUi(modernHtml);
  assert.equal(modernAudit.passed, true, `Modern fixture must pass auditModernFrontendUi: ${modernAudit.issues.join('; ')}`);
  assert.equal(modernAudit.checks.no_purple_palette, true);
  assert.equal(modernAudit.checks.four_gradient_color_system, true);
  assert.equal(modernAudit.checks.glassmorphism_surface, true);
  assert.equal(modernAudit.checks.motion_or_scroll_effects, true);
  assert.equal(modernAudit.checks.full_width_hero_image, true);
  assert.equal(modernAudit.checks.theme_toggle, true);
  assert.equal(modernAudit.checks.bottom_dock_menu, true);
  const modernInspect = inspectRenderedHtml(modernHtml, undefined, { requireModernUi: true });
  assert.equal(modernInspect.passed, true, `Modern fixture must pass inspectRenderedHtml: ${modernInspect.issues.join('; ')}`);

  // Tailwind arbitrary/utility 4-stop + full glassmorphism + full Framer Motion + full-width hero + toggle + dock must pass
  const tailwindModernHtml = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="generator" content="Build by konoha"/><style>:root{--grad-1:#f59e0b;--grad-2:#f43f5e;--grad-3:#0ea5e9;--grad-4:#14b8a6;--grad-mesh:linear-gradient(135deg,#f59e0b,#f43f5e,#0ea5e9,#14b8a6);--surf:rgba(255,255,255,0.72)}[data-theme="dark"]{--surf:rgba(18,15,16,0.68)}@media(prefers-reduced-motion:reduce){*{animation:none}}</style></head><body class="pb-20 bg-[linear-gradient(135deg,#f59e0b_0%,#f43f5e_34%,#0ea5e9_68%,#14b8a6_100%)]"><div role="progressbar" data-scroll-progress="0"></div><nav aria-label="Primary" class="bg-white/70 backdrop-blur-xl backdrop-saturate-150 border border-white/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] rounded-full"><a href="/">Home</a><button data-theme-toggle aria-label="Toggle theme" onclick="localStorage.setItem(\'k\',\'dark\');document.documentElement.dataset.theme=\'light\'">Theme</button></nav><section aria-roledescription="carousel" class="w-full perspective-[1200px] transition-transform" data-spring-physics="stiffness:280,damping:24" data-choreography="stagger:60ms" data-scroll-story="hero"><button role="tab">1</button><button role="tab">2</button><button role="tab">3</button><button aria-label="Next slide">Next</button><img class="w-full object-cover" src="/assets/brand-hero.webp"/></section><nav data-bottom-dock class="fixed bottom-3 bg-white/70 backdrop-blur-xl min-h-[44px]"><a href="#a">Home</a><a href="#b">Work</a></nav><script>new IntersectionObserver(()=>{});</script><footer>Build by konoha</footer></body></html>';
  const twAudit = auditModernFrontendUi(tailwindModernHtml);
  assert.equal(twAudit.passed, true, `Tailwind 4-gradient + full glass + Motion fixture must pass: ${twAudit.issues.join('; ')}`);
  const clockWarnHtml = tailwindModernHtml.replace('</body>', '<script>new THREE.Clock();</script></body>');
  assert.equal(auditModernFrontendUi(clockWarnHtml).checks.runtime_hygiene, false, 'THREE.Clock must fail runtime_hygiene in auditModernFrontendUi');
  console.log('✓ Modern UI/UX audit gate enforces 4-gradient color + full glassmorphism + runtime hygiene');
}

async function run(): Promise<void> {
  verifyBuildSpecContracts();
  console.log('✓ Unified 4-framework build_from_text & build_from_source contracts verified');
  verifyGate1AndContractEnforcement();
  console.log('✓ Gate 1 plan compiler & OMP/Pi/agent contracts enforce 4-gradient & full glassmorphism');
  verifyJoninSkillParity();
  console.log('✓ Jonin skill budget and 4-framework UI/Motion reference parity verified');
  verifyModernUiAuditGate();
  await verifyPlaywrightUiContract();
  console.log('\nAll test_four_framework_modern_ui_contract checks passed cleanly!');
}

run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
