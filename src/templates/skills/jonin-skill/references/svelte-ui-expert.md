# SvelteKit UI Expert & Modern UX Blueprints (Svelte 5 Runes)

Canonical UI architecture and production blueprints for **SvelteKit 2 + Svelte 5 Runes (`src/routes/`)** web applications with full parity across **Modern Glassmorphism, Full Motion, Scroll Interaction Effects, Unique Modern Navigation Menus, Interactive Hero Banner Carousels, and Zero-Slop Quality Gates**.

---

## Core UI/UX Mandates (SvelteKit 2 + Svelte 5)

1. **Creative Direction & Scoped Styling**:
   - Be as creative, bold, and unexpected as possible in layout, motion, interaction, and visual effects tailored to the 9-field design brief (`build_from_text` / `build_from_source`); reject SaaS/AI template defaults, with no restrictions on effect types, choreography, or composition beyond technical, color, and glass guardrails.
   - Author native Svelte `<style>` blocks backed by canonical CSS custom properties in `src/app.css` (`--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur`, `--glass-highlight`) with clean aliases and WCAG AA (`>= 4.5:1` / `>= 3:1` large) contrast against the worst-case gradient stop. Skip Tailwind on greenfield scaffolded apps per `src/mcp/build_spec_common.ts`.
2. **4-Stop Analogous OKLCH Palette, Single-Layer Glassmorphism & Scrolled-Header Contrast**:
   - Emit canonical tokens ONCE per mode (`--glass-blur`: `20px` light / `24px` dark) with clean aliases (`--grad-1: var(--g1)`..`--grad-4: var(--g4)`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas: var(--bg)`, `--text-primary: var(--text)`, `--bg-glass: var(--glass-bg)`, `--border-hairline: var(--glass-border)`), same analogous OKLCH hue family across light/dark (chroma `<= 0.13` light / `<= 0.10` dark, monotonic lightness steps `>= 0.12`, tinted non-`#fff`/`#000` `--bg`), plus explicit `--header-scrolled-bg` / `--header-scrolled-fg`. Strictly ban hues `255°–355°` & `234°–255°` (`purple`, `violet`, `indigo`, `magenta`, `fuchsia`, `orchid`, `hot pink`, `lavender`, `lilac`, `periwinkle`, `royal blue`), neon cyan (`185°–215°`, `C > 0.14`), electric lime, default SaaS blue (`#3B82F6` & neighbors), banned combos (`orange->pink`, `teal->purple`, `cyan->magenta`, complementary pairs), and `background-blend-mode: screen` washout.
   - Enforce **single-layer glassmorphism** (`backdrop-filter: blur(var(--glass-blur)) saturate(180%)`, translucent `color-mix(in oklch, ...)` `--glass-bg`, `1px` `--glass-border`, `inset 0 1px 0` `--glass-highlight`, `@supports not (backdrop-filter: blur(1px))` solid fallback, real tonal variation behind glass) across top-level cards, banners, carousels, nav/popovers/menus, and mobile dock. Strictly enforce **NO glass stacked on glass**, **no colored glow / no neon outline**, and ban plain opaque `bg-white` cards or ad-hoc corner tints.
3. **JS-Driven Choreography (`svelte/motion` + `motion`), First-Class Three.js & Runtime Hygiene**:
   - Every animation and visual effect MUST be JS-driven (never CSS-only `:hover` or `transition:` alone): `svelte/motion` `Spring`/`Tween` + `svelte/animate` `flip` + `'motion'` (`animate`, `inView`, `scroll`, `stagger`, `spring` — see `jonin-skill/motion-svelte`), Web Animations API, `requestAnimationFrame`, Canvas, WebGL/Three.js, or SVG scripting (CSS is supporting only). Read palette values from CSS variable tokens (`getComputedStyle` or `var(--...)`) — NEVER hardcode colors in JS. Three.js (`three`, `@threlte/core`) + WebGL + Canvas are FIRST-CLASS supported in SvelteKit (`onMount`/`onDestroy`/`$effect` cleanup, `THREE.Timer` or RAF delta + `THREE.PCFShadowMap`; ban `THREE.Clock` and `PCFSoftShadowMap`). Apply `touch-action: none` on `@use-gesture`/drag targets, `@media (prefers-reduced-motion: reduce)`, and zero console/build warnings.
4. **Seeded Desktop Nav + Mobile-Only Bottom Dock (Zero Hamburger)**:
   - Follow seeded `desktop_nav_pattern` (`floating-frosted-capsule`, `split-command-pill`, `compact-side-rail`, `editorial-popover-bar` — `14px-16px` / `0.9375rem`, `>= 44x44px`, `Escape`/Tab, zero duplicate nav DOM). On mobile (`< 768px`), render ONLY mobile-only `data-bottom-dock` (`@media (min-width: 768px) { display: none; }` so never visible on desktop); strictly ban hamburger toggles, mobile drawers, slide-out menus, and oversized full-screen display-font menu overlays (`>= 24px` nav links or `100vh`/`inset: 0`).
5. **Full-Width Photographic Hero Banner Carousel & Frameless 3D**:
   - Hero banner must be full-width edge-to-edge (`width: 100%`, `min-height: 78dvh`, no `max-width`/boxed/rounded card wrapper) and render a full-bleed photographic `<img>` banner (`object-cover`; strictly ban boxed SVG placeholder cards); hero 3D model renders frameless and transparent proportional to slides (no box, border, opaque bg, or white panel). Enforce `>= 4` slides, `aria-roledescription="carousel"`, prev/next, dots, `ArrowLeft`/`ArrowRight`, swipe, hover/focus pause, reduced-motion safe.
6. **Konoha Signature, Real-Time Dev & Zero-Slop Gate**:
   - Include `<meta name="generator" content="Build by konoha">` in `<svelte:head>` / `app.html` and render visible `Build by konoha` in `<footer>`.
   - Use `@phosphor-icons/web` or hand-exported inline SVGs (never `lucide-svelte`, zero UI emojis).
   - Preview continuously with `konoha dev` / `rtk pnpm dev` (`live_browser_monitor`), verify `pnpm audit --audit-level=high` (`0` critical/high CVEs), `rtk npx aislop scan --changes` (`100/100`), and `pnpm run check && pnpm run lint && pnpm run build` (`0` errors, `0` warnings).

---

## Canonical Production Blueprints (Svelte 5 Runes)

### Blueprint 1: `src/styles/tokens.css` (Gluck + Aurem Dark-First Glass, 3-Theme & Bento Tokens)

```css
:root,
[data-theme="light"] {
  --bg: oklch(0.96 0.012 72);
  --text: oklch(0.18 0.018 48);
  --g1: oklch(0.76 0.11 76);
  --g2: oklch(0.64 0.12 62);
  --g3: oklch(0.52 0.12 48);
  --g4: oklch(0.40 0.10 38);
  --glass-bg: color-mix(in oklch, color-mix(in oklch, var(--bg) 86%, var(--g1)) 76%, transparent);
  --glass-border: color-mix(in oklch, var(--text) 14%, transparent);
  --glass-blur: 20px;
  --glass-highlight: inset 0 1px 0 color-mix(in oklch, var(--bg) 72%, transparent), 0 14px 36px color-mix(in oklch, var(--text) 10%, transparent);
  --header-scrolled-bg: color-mix(in oklch, var(--bg) 92%, var(--g1));
  --header-scrolled-fg: var(--text);

  /* Canonical aliases (defined once) */
  --bg-canvas: var(--bg);
  --text-primary: var(--text);
  --text-muted: color-mix(in oklch, var(--text) 68%, var(--bg));
  --bg-glass: var(--glass-bg);
  --border-hairline: var(--glass-border);
  --glass-specular: var(--glass-highlight);
  --grad-1: var(--g1);
  --grad-2: var(--g2);
  --grad-3: var(--g3);
  --grad-4: var(--g4);
  --grad-mesh: linear-gradient(135deg, var(--grad-1) 0%, var(--grad-2) 34%, var(--grad-3) 68%, var(--grad-4) 100%);
  --grad-ambient: radial-gradient(circle at 14% 18%, color-mix(in oklch, var(--grad-1) 20%, transparent) 0%, transparent 48%), radial-gradient(circle at 86% 16%, color-mix(in oklch, var(--grad-2) 18%, transparent) 0%, transparent 46%), radial-gradient(circle at 78% 82%, color-mix(in oklch, var(--grad-3) 16%, transparent) 0%, transparent 52%), radial-gradient(circle at 18% 84%, color-mix(in oklch, var(--grad-4) 18%, transparent) 0%, transparent 50%);
  --accent-primary: var(--grad-3);
  --container-max: 1300px;
  --section-pad-y: clamp(10rem, 14vw, 12.5rem);
  --radius-panel: 20px;
  --ease-expo: cubic-bezier(0.16, 1, 0.3, 1);
  --ease-curtain: cubic-bezier(0.63, 0, 0.22, 1);
}

[data-theme="dark"] {
  --bg: oklch(0.14 0.014 45);
  --text: oklch(0.94 0.012 72);
  --g1: oklch(0.32 0.08 40);
  --g2: oklch(0.45 0.09 52);
  --g3: oklch(0.58 0.095 64);
  --g4: oklch(0.71 0.09 76);
  --glass-bg: color-mix(in oklch, color-mix(in oklch, var(--bg) 84%, var(--g1)) 74%, transparent);
  --glass-border: color-mix(in oklch, var(--text) 18%, transparent);
  --glass-blur: 24px;
  --glass-highlight: inset 0 1px 0 color-mix(in oklch, var(--text) 20%, transparent), 0 16px 40px color-mix(in oklch, var(--bg) 52%, transparent);
  --header-scrolled-bg: color-mix(in oklch, var(--bg) 92%, var(--g1));
  --header-scrolled-fg: var(--text);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: oklch(0.14 0.014 45);
    --text: oklch(0.94 0.012 72);
    --g1: oklch(0.32 0.08 40);
    --g2: oklch(0.45 0.09 52);
    --g3: oklch(0.58 0.095 64);
    --g4: oklch(0.71 0.09 76);
    --glass-bg: color-mix(in oklch, color-mix(in oklch, var(--bg) 84%, var(--g1)) 74%, transparent);
    --glass-border: color-mix(in oklch, var(--text) 18%, transparent);
    --glass-blur: 24px;
    --glass-highlight: inset 0 1px 0 color-mix(in oklch, var(--text) 20%, transparent), 0 16px 40px color-mix(in oklch, var(--bg) 52%, transparent);
    --header-scrolled-bg: color-mix(in oklch, var(--bg) 92%, var(--g1));
    --header-scrolled-fg: var(--text);
  }
}

body {
  background-color: var(--bg);
  background-image: var(--grad-ambient);
  color: var(--text);
}

.bento-shell {
  max-width: var(--container-max);
  margin: 0 auto;
  padding-block: var(--section-pad-y);
}

.bento-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1.5rem;
}

.bento-tile { min-height: 303px; }
.bento-tile.featured { grid-column: span 2; grid-row: span 2; min-height: 635px; }

@media (max-width: 960px) {
  .bento-grid { grid-template-columns: 1fr; }
  .bento-tile.featured { grid-column: auto; grid-row: auto; min-height: 360px; }
}

.glass-panel,
.glass-card,
article,
.card,
.bento-tile,
.product-card,
.feature-card,
.metric-card,
.content-card,
.banner,
.popover,
.nav-capsule,
.ctrl-btn {
  background: linear-gradient(145deg, var(--glass-bg), color-mix(in oklch, var(--bg) 62%, transparent));
  backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  border: 1px solid var(--glass-border);
  border-radius: var(--radius-panel);
  box-shadow: var(--glass-highlight);
}
@supports not (backdrop-filter: blur(1px)) {
  .glass-panel,
  .glass-card,
  article,
  .card,
  .bento-tile,
  .product-card,
  .feature-card,
  .metric-card,
  .content-card,
  .banner,
  .popover,
  .nav-capsule,
  .ctrl-btn {
    background: color-mix(in oklch, var(--bg) 92%, var(--g1));
  }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
```

### Blueprint 2: `src/lib/components/GlassMorphNav.svelte` (Unique Floating Glass Menu + Scroll Progress)

```svelte
<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { animate, scroll, spring } from 'motion';

  interface NavLinkItem {
    label: string;
    href: string;
  }

  let { brandName = 'Atelier', links = [] as NavLinkItem[] } = $props<{
    brandName?: string;
    links?: NavLinkItem[];
  }>();

  let scrolled = $state(false);
  let meterEl: HTMLElement | null = null;

  function updateScrollState(): void {
    scrolled = window.scrollY > 18;
  }

  function pulsePill(el: EventTarget | null, scale: number): void {
    if (el instanceof HTMLElement && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      animate(el, { transform: `scale(${scale})` }, { type: spring, stiffness: 360, damping: 24 });
    }
  }

  onMount(() => {
    updateScrollState();
    window.addEventListener('scroll', updateScrollState, { passive: true });
    const stopMeter = meterEl ? scroll(animate(meterEl, { transform: ['scaleX(0)', 'scaleX(1)'] })) : () => {};
    return () => {
      window.removeEventListener('scroll', updateScrollState);
      stopMeter();
    };
  });
</script>

<header class="nav-shell" class:is-scrolled={scrolled}>
  <div bind:this={meterEl} class="scroll-meter" aria-hidden="true"></div>
  <div class="nav-capsule">
    <a href="/" class="brand">{brandName}</a>

    <nav aria-label="Primary navigation" class="desktop-links">
      {#each links as item (item.href)}
        <a
          href={item.href}
          aria-current={page.url.pathname === item.href ? 'page' : undefined}
          class="nav-pill"
          class:active={page.url.pathname === item.href}
          onpointerenter={(e) => pulsePill(e.currentTarget, 1.05)}
          onpointerleave={(e) => pulsePill(e.currentTarget, 1)}
        >
          {item.label}
        </a>
      {/each}
    </nav>
  </div>
</header>

<style>
  .nav-shell { position: sticky; top: 0; z-index: 40; width: 100%; padding: 0.75rem 1.25rem; }
  .scroll-meter { position: fixed; top: 0; left: 0; right: 0; height: 3px; background: var(--grad-mesh); transform-origin: left center; z-index: 50; }
  .nav-capsule { max-width: 1120px; margin: 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 0.65rem 1rem; border-radius: 16px; border: 1px solid transparent; }
  .is-scrolled .nav-capsule { background: var(--header-scrolled-bg); color: var(--header-scrolled-fg); backdrop-filter: blur(var(--glass-blur)) saturate(180%); -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%); border-color: var(--glass-border); box-shadow: var(--glass-highlight); }
  .brand { color: inherit; font-weight: 700; text-decoration: none; }
  .desktop-links { display: none; gap: 0.5rem; align-items: center; }
  .nav-pill { min-height: 44px; display: inline-flex; align-items: center; padding: 0 0.9rem; font-size: 0.9375rem; border-radius: 999px; color: var(--text-muted); text-decoration: none; }
  .nav-pill.active, .nav-pill:hover { color: var(--text-primary); background-image: var(--grad-mesh); border: 1px solid var(--border-hairline); }
  @media (min-width: 768px) { .desktop-links { display: flex; } }
</style>
```

### Blueprint 3: `src/lib/components/InteractiveHeroBannerCarousel.svelte`

```svelte
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { Spring } from 'svelte/motion';
  import { animate, inView, scroll, stagger, spring } from 'motion';

  export interface BannerSlide {
    id: string;
    eyebrow: string;
    headline: string;
    summary: string;
    image: string;
    imageAlt: string;
  }

  let { slides = [] as BannerSlide[], intervalMs = 3400 } = $props<{
    slides?: BannerSlide[];
    intervalMs?: number;
  }>();

  let activeIndex = $state(0);
  let paused = $state(false);
  let touchStartX = $state<number | null>(null);
  let stageEl: HTMLElement | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopView: (() => void) | null = null;
  let stopBanner: (() => void) | null = null;
  const tilt = new Spring({ x: 0, y: 0 }, { stiffness: 0.16, damping: 0.78 });

  const activeSlide = $derived(slides[activeIndex] || null);

  function goTo(index: number): void {
    if (slides.length === 0) return;
    activeIndex = ((index % slides.length) + slides.length) % slides.length;
    if (stageEl && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      animate(stageEl.querySelectorAll('.slide-body'), { opacity: [0.4, 1], transform: ['translateX(14px)', 'translateX(0px)'] }, { type: spring, stiffness: 280, damping: 26 });
    }
  }

  function step(delta: number): void {
    goTo(activeIndex + delta);
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      step(1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      step(-1);
    }
  }

  onMount(() => {
    if (typeof window === 'undefined') return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (stageEl && !reduced) {
      stopView = inView(stageEl, () => {
        const items = stageEl?.querySelectorAll<HTMLElement>('[data-hero-stagger]');
        if (items && items.length > 0) {
          animate(items, { opacity: [0, 1], transform: ['translateY(22px)', 'translateY(0px)'] }, { type: spring, stiffness: 260, damping: 24, delay: stagger(0.08) });
        }
      });
      const bannerEl = stageEl.querySelector<HTMLElement>('.hero-banner-img');
      if (bannerEl) stopBanner = scroll(animate(bannerEl, { transform: ['scale(1.0)', 'scale(1.06)'] }), { target: stageEl });
    }
    if (slides.length <= 1 || reduced) return;
    timer = setInterval(() => {
      if (!paused) step(1);
    }, intervalMs);
  });

  onDestroy(() => {
    if (timer) clearInterval(timer);
    if (stopView) stopView();
    if (stopBanner) stopBanner();
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
  bind:this={stageEl}
  class="hero-carousel-stage"
  aria-roledescription="carousel"
  aria-label="Featured showcase highlights"
  tabindex="0"
  onkeydown={handleKeydown}
  onpointermove={(e) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    tilt.target = { x: ((e.clientY - r.top) / r.height - 0.5) * -4, y: ((e.clientX - r.left) / r.width - 0.5) * 4 };
  }}
  onpointerleave={() => { tilt.target = { x: 0, y: 0 }; paused = false; }}
  onmouseenter={() => { paused = true; }}
  onfocusin={() => { paused = true; }}
  onfocusout={() => { paused = false; }}
  ontouchstart={(e) => { touchStartX = e.touches[0]?.clientX ?? null; }}
  ontouchend={(e) => {
    if (touchStartX === null) return;
    const dx = (e.changedTouches[0]?.clientX ?? touchStartX) - touchStartX;
    if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
    touchStartX = null;
  }}
>
  {#if activeSlide}
    {#key activeSlide.id}
      <img class="hero-banner-img" src={activeSlide.image} alt={activeSlide.imageAlt || activeSlide.headline} />
      <div class="slide-body slide-3d" style="transform: perspective(1200px) rotateX({tilt.current.x}deg) rotateY({tilt.current.y}deg);" aria-live="polite">
        <span data-hero-stagger class="eyebrow">{activeSlide.eyebrow}</span>
        <h1 data-hero-stagger>{activeSlide.headline}</h1>
        <p data-hero-stagger>{activeSlide.summary}</p>
      </div>
    {/key}
  {/if}

  <div class="controls">
    <div class="dots" role="tablist" aria-label="Slide selector">
      {#each slides as slide, idx (slide.id)}
        <button
          type="button"
          role="tab"
          aria-selected={idx === activeIndex}
          aria-label="Slide {idx + 1}: {slide.headline}"
          class="dot"
          class:active={idx === activeIndex}
          onclick={() => goTo(idx)}
        ></button>
      {/each}
    </div>
    <div class="arrows">
      <button type="button" class="ctrl-btn" aria-label="Previous slide" onclick={() => step(-1)}>Prev</button>
      <button type="button" class="ctrl-btn" aria-label="Next slide" onclick={() => step(1)}>Next</button>
    </div>
  </div>
</section>

<style>
  .hero-carousel-stage { position: relative; width: 100%; min-height: 78dvh; overflow: hidden; display: grid; align-content: end; gap: 1.5rem; padding: clamp(2rem, 5vw, 4rem); perspective: 1200px; transform-style: preserve-3d; }
  .hero-banner-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 0; }
  .slide-body, .controls { position: relative; z-index: 1; }
  .eyebrow { color: var(--accent-primary); font-size: 0.75rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
  h1 { color: var(--text-primary); font-size: clamp(2rem, 5vw, 3.5rem); margin: 0.35rem 0; line-height: 1.08; }
  p { color: var(--text-muted); max-width: 58ch; margin: 0; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem; }
  .dots, .arrows { display: flex; align-items: center; gap: 0.5rem; }
  .dot {
    width: 12px;
    height: 12px;
    border-radius: 999px;
    border: 1px solid var(--border-hairline);
    background: var(--bg-glass);
    cursor: pointer;
  }
  .dot.active { background: var(--grad-mesh); transform: scale(1.2); }
  .ctrl-btn {
    min-width: 44px;
    min-height: 44px;
    padding: 0 0.9rem;
    border-radius: 12px;
    border: 1px solid var(--glass-border);
    background: var(--glass-bg);
    backdrop-filter: blur(var(--glass-blur)) saturate(180%);
    -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%);
    box-shadow: var(--glass-highlight);
    color: var(--text);
    cursor: pointer;
  }
  .ctrl-btn:focus-visible, .dot:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
</style>
```

### Blueprint 4: Light/Dark/System Theme Toggle, Mobile-Only Frosted Bottom Dock & Route Transition (Svelte 5 First-Pass Mandatory)
```svelte
<!-- src/lib/components/ThemeToggleAndDock.svelte -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { Spring } from 'svelte/motion';
  interface DockItem { href: string; label: string; }
  type ThemeMode = 'light' | 'dark' | 'system';
  let { items = [] }: { items: DockItem[] } = $props();
  let theme = $state<ThemeMode>('system');
  const pillScale = new Spring(1, { stiffness: 0.25, damping: 0.72 });

  function applyTheme(mode: ThemeMode): void {
    const resolved = mode === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : mode;
    document.documentElement.dataset.theme = resolved;
  }

  onMount(() => {
    const raw = localStorage.getItem('konoha-theme');
    const saved: ThemeMode = raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
    theme = saved;
    applyTheme(saved);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSys = () => { if (theme === 'system') applyTheme('system'); };
    mq.addEventListener('change', onSys);
    return () => mq.removeEventListener('change', onSys);
  });

  function cycleTheme(): void {
    const order: ThemeMode[] = ['light', 'dark', 'system'];
    theme = order[(order.indexOf(theme) + 1) % order.length];
    localStorage.setItem('konoha-theme', theme);
    applyTheme(theme);
  }
</script>

<button type="button" data-theme-toggle aria-pressed={theme === 'light'} aria-label="Cycle light, dark, or system theme" class="theme-pill glass-panel" onclick={cycleTheme}>
  Theme: {theme}
</button>

<nav data-bottom-dock aria-label="Bottom quick navigation" class="bottom-dock glass-panel">
  {#each items as item (item.href)}
    <a href={item.href} style="transform: scale({pillScale.current});" onpointerenter={() => { pillScale.target = 1.04; }} onpointerleave={() => { pillScale.target = 1; }}>{item.label}</a>
  {/each}
</nav>

<style>
  .theme-pill { min-height: 44px; padding: 0 1rem; border-radius: 999px; font-size: 0.9375rem; color: var(--text-primary); cursor: pointer; }
  .bottom-dock {
    position: fixed; left: 50%; transform: translateX(-50%);
    bottom: calc(0.75rem + env(safe-area-inset-bottom)); z-index: 910;
    display: flex; align-items: center; gap: 0.35rem; padding: 0.35rem 0.65rem; border-radius: 999px;
    backdrop-filter: blur(var(--glass-blur)) saturate(180%); -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  }
  @media (min-width: 768px) { .bottom-dock { display: none; } }
  .bottom-dock a { min-height: 44px; display: inline-flex; align-items: center; padding: 0 0.85rem; font-size: 0.9375rem; color: var(--text-primary); text-decoration: none; border-radius: 999px; }
</style>
```
- **Clearance & First-Pass Gate**: Give `<main>` `padding-bottom: 5.5rem;` (`pb-20`) so bottom dock never overlaps content. Zero-FOUC inline `<head>` script in `src/app.html` initializes `data-theme` (and `<html data-scroll-behavior="smooth">` when CSS sets smooth scroll) before paint.
- **Route Change Transition (`src/routes/+layout.svelte`)**:
```svelte
<script lang="ts">
  import { onNavigate } from '$app/navigation';
  let transitioning = $state(false);
  onNavigate((nav) => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    transitioning = true;
    nav.complete.finally(() => { setTimeout(() => { transitioning = false; }, 1000); });
  });
</script>
<div class="route-veil" class:active={transitioning} aria-hidden="true"></div>
<style>
  .route-veil { position: fixed; inset: 0; pointer-events: none; z-index: 80; background: var(--grad-mesh); transform: scaleY(0); transform-origin: bottom; transition: transform 1000ms cubic-bezier(.63, 0, .22, 1); }
  .route-veil.active { transform: scaleY(1); }
</style>
```
- **Dynamic Artistic Error (`src/routes/+error.svelte`)**: Read `$page.status`; render distinct 404 vs 5xx artistic SVG/gradient layout variants inside `.glass-panel` (never one static fallback).
- **Interactive `.glb` & First-Class Three.js (`@threlte/core` / `three` + `@yamanaka` `primary_glb_path`)**: Three.js, `@threlte/core`, WebGL, and Canvas are FIRST-CLASS supported in SvelteKit (`onMount`/`$effect`/`onDestroy` cleanup). Dynamic-import `@threlte/core` or `three` (`GLTFLoader`) when intersecting viewport (`IntersectionObserver`), using `THREE.Timer` + `THREE.PCFShadowMap` (ban `THREE.Clock` / `PCFSoftShadowMap`), reading CSS colors via `getComputedStyle(document.documentElement)` (never hardcode colors in JS), showing an immediate high-res `<img src={posterUrl} alt="3D showcase poster" />` fallback, and calling `geometry.dispose()`, `material.dispose()`, and `renderer.dispose()` cleanly in teardown.
- **Standalone Project Hygiene**: Fresh independent `package.json` (`svelte@^5.60.2`, `@sveltejs/kit@^3.5.0`, `three@^0.187.0`, `motion@^15.0.1`, `gsap@^3.15.1`, `@phosphor-icons/svelte`), `@chunin` latest version check prior to scaffold, zero Lucide imports, `Build by konoha` signature.
