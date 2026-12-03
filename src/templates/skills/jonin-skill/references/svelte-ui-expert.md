# SvelteKit UI Expert & Modern UX Blueprints (Svelte 5 Runes)

Canonical UI architecture and production blueprints for **SvelteKit 2 + Svelte 5 Runes (`src/routes/`)** web applications with full parity across **Modern Glassmorphism, Full Motion, Scroll Interaction Effects, Unique Modern Navigation Menus, Interactive Hero Banner Carousels, and Zero-Slop Quality Gates**.

---

## Core UI/UX Mandates (SvelteKit 2 + Svelte 5)

1. **Brief-Driven Dynamic Composition & Scoped Styling**:
   - Compose hero stages, sections, and routes dynamically from the 9-field design brief (`build_from_text` / `build_from_source`).
   - Author native Svelte `<style>` blocks backed by semantic CSS custom properties in `src/app.css` (`--bg-canvas`, `--bg-surface`, `--bg-glass`, `--text-primary`, `--text-muted`, `--border-hairline`, `--accent-primary`) with WCAG AA (`>= 4.5:1`) contrast. Skip Tailwind on greenfield scaffolded apps per `src/mcp/build_spec_common.ts`.
2. **Modern Glassmorphism**:
   - Apply translucent layered surfaces (`backdrop-filter: blur(14px)`), crisp 1px hairline borders, and subtle highlight rims selectively to 1-2 focal surfaces (`sticky` capsule nav, hero card, command drawer) so foreground clarity never blurs into flat grey.
3. **Full Motion & Modern Scroll Interaction Effects**:
   - Pair Svelte 5 reactive physics (`import { Spring, Tween } from 'svelte/motion'`) with `'motion'` (`animate`, `inView`, `scroll`, `stagger` — see `jonin-skill/motion-svelte`) using GPU-composited `transform` and `opacity` only.
   - Include live reading scroll progress, sticky glass header scroll state, staggered `IntersectionObserver` section reveals, zero CLS, cleanup in `onDestroy`/effect return, and `@media (prefers-reduced-motion: reduce)` fallbacks.
4. **Unique Modern Navigation Menu**:
   - Build a domain-distinct floating frosted command capsule or morphing sticky navigation bar with mobile command drawer (`>= 44x44px` tap targets, `Escape`/keyboard Tab support, zero duplicate nav DOM trees).
5. **Interactive Hero Banner Carousel**:
   - When the brief includes multi-slide hero highlights, use `aria-roledescription="carousel"`, real prev/next buttons, clickable dot indicators, `ArrowLeft`/`ArrowRight` keyboard controls, touch swipe gestures, hover/focus autoplay pause, and smooth reduced-motion-safe transitions.
6. **Konoha Signature, Real-Time Dev & Zero-Slop Gate**:
   - Include `<meta name="generator" content="Build by konoha">` in `<svelte:head>` / `app.html` and render visible `Build by konoha` in `<footer>`.
   - Use `@phosphor-icons/web` or hand-exported inline SVGs (never `lucide-svelte`, zero UI emojis).
   - Preview continuously with `konoha dev` / `rtk pnpm dev` (`live_browser_monitor`), verify `pnpm audit --audit-level=high` (`0` critical/high CVEs), `rtk npx aislop scan --changes` (`100/100`), and `pnpm run check && pnpm run lint && pnpm run build` (`0` errors, `0` warnings).

---

## Canonical Production Blueprints (Svelte 5 Runes)

### Blueprint 1: `src/styles/tokens.css` (Glassmorphism & Contrast-Verified Tokens)

```css
:root {
  --bg-canvas: #0b1120;
  --bg-surface: #111a2e;
  --bg-glass: rgba(17, 26, 46, 0.72);
  --text-primary: #f8fafc;
  --text-muted: #cbd5e1;
  --border-hairline: rgba(248, 250, 252, 0.14);
  --accent-primary: #38bdf8;
  --radius-panel: 18px;
}

.glass-panel {
  background: var(--bg-glass);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid var(--border-hairline);
  border-radius: var(--radius-panel);
  box-shadow: 0 18px 42px rgba(2, 6, 23, 0.36);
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

  interface NavLinkItem {
    label: string;
    href: string;
  }

  let { brandName = 'Atelier', links = [] as NavLinkItem[] } = $props<{
    brandName?: string;
    links?: NavLinkItem[];
  }>();

  let scrolled = $state(false);
  let scrollProgress = $state(0);
  let menuOpen = $state(false);

  function updateScrollState(): void {
    const doc = document.documentElement;
    const maxScroll = Math.max(1, doc.scrollHeight - window.innerHeight);
    scrolled = window.scrollY > 18;
    scrollProgress = Math.min(1, Math.max(0, window.scrollY / maxScroll));
  }

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && menuOpen) menuOpen = false;
  }

  onMount(() => {
    updateScrollState();
    window.addEventListener('scroll', updateScrollState, { passive: true });
    return () => window.removeEventListener('scroll', updateScrollState);
  });
</script>

<svelte:window onkeydown={handleWindowKeydown} />

<header class="nav-shell" class:is-scrolled={scrolled}>
  <div class="scroll-meter" style="transform: scaleX({scrollProgress});" aria-hidden="true"></div>
  <div class="nav-capsule">
    <a href="/" class="brand">{brandName}</a>

    <nav aria-label="Primary navigation" class="desktop-links">
      {#each links as item (item.href)}
        <a
          href={item.href}
          aria-current={page.url.pathname === item.href ? 'page' : undefined}
          class="nav-pill"
          class:active={page.url.pathname === item.href}
        >
          {item.label}
        </a>
      {/each}
    </nav>

    <button
      type="button"
      class="menu-trigger"
      aria-expanded={menuOpen}
      aria-controls="mobile-command-drawer"
      onclick={() => { menuOpen = !menuOpen; }}
    >
      {menuOpen ? 'Close' : 'Menu'}
    </button>
  </div>

  {#if menuOpen}
    <nav id="mobile-command-drawer" aria-label="Mobile menu" class="mobile-drawer">
      {#each links as item (item.href)}
        <a href={item.href} class="drawer-link" onclick={() => { menuOpen = false; }}>
          {item.label}
        </a>
      {/each}
    </nav>
  {/if}
</header>

<style>
  .nav-shell {
    position: sticky;
    top: 0;
    z-index: 40;
    width: 100%;
    padding: 0.75rem 1.25rem;
    transition: padding 220ms ease;
  }
  .scroll-meter {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    height: 3px;
    background: var(--accent-primary);
    transform-origin: left center;
    z-index: 50;
  }
  .nav-capsule {
    max-width: 1120px;
    margin: 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    padding: 0.65rem 1rem;
    border-radius: 16px;
    border: 1px solid transparent;
    transition: background-color 220ms ease, border-color 220ms ease, transform 220ms ease;
  }
  .is-scrolled .nav-capsule {
    background: var(--bg-glass);
    backdrop-filter: blur(14px);
    border-color: var(--border-hairline);
  }
  .brand { color: var(--text-primary); font-weight: 700; text-decoration: none; }
  .desktop-links { display: none; gap: 0.5rem; align-items: center; }
  .nav-pill {
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    padding: 0 0.9rem;
    border-radius: 999px;
    color: var(--text-muted);
    text-decoration: none;
    transition: color 180ms ease, background-color 180ms ease;
  }
  .nav-pill.active, .nav-pill:hover {
    color: var(--text-primary);
    background: rgba(56, 189, 248, 0.16);
  }
  .menu-trigger {
    min-width: 44px;
    min-height: 44px;
    padding: 0 0.9rem;
    border-radius: 12px;
    border: 1px solid var(--border-hairline);
    background: var(--bg-glass);
    color: var(--text-primary);
    cursor: pointer;
  }
  .mobile-drawer {
    margin: 0.5rem auto 0;
    max-width: 1120px;
    display: flex;
    flex-direction: column;
    gap: 0.35rem;
    padding: 0.75rem;
    border-radius: 16px;
    background: var(--bg-glass);
    backdrop-filter: blur(14px);
    border: 1px solid var(--border-hairline);
  }
  .drawer-link {
    min-height: 44px;
    display: flex;
    align-items: center;
    padding: 0 0.85rem;
    color: var(--text-primary);
    text-decoration: none;
  }
  @media (min-width: 900px) {
    .desktop-links { display: flex; }
    .menu-trigger, .mobile-drawer { display: none; }
  }
</style>
```

### Blueprint 3: `src/lib/components/InteractiveHeroBannerCarousel.svelte`

```svelte
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';

  export interface BannerSlide {
    id: string;
    eyebrow: string;
    headline: string;
    summary: string;
  }

  let { slides = [] as BannerSlide[], intervalMs = 5200 } = $props<{
    slides?: BannerSlide[];
    intervalMs?: number;
  }>();

  let activeIndex = $state(0);
  let paused = $state(false);
  let touchStartX = $state<number | null>(null);
  let timer: ReturnType<typeof setInterval> | null = null;

  const activeSlide = $derived(slides[activeIndex] || null);

  function goTo(index: number): void {
    if (slides.length === 0) return;
    activeIndex = ((index % slides.length) + slides.length) % slides.length;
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

  function startAutoplay(): void {
    if (typeof window === 'undefined' || slides.length <= 1) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      if (!paused) step(1);
    }, intervalMs);
  }

  onMount(() => { startAutoplay(); });
  onDestroy(() => { if (timer) clearInterval(timer); });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
  class="glass-panel hero-carousel-stage"
  aria-roledescription="carousel"
  aria-label="Featured showcase highlights"
  tabindex="0"
  onkeydown={handleKeydown}
  onmouseenter={() => { paused = true; }}
  onmouseleave={() => { paused = false; }}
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
    <div class="slide-body" aria-live="polite">
      <span class="eyebrow">{activeSlide.eyebrow}</span>
      <h1>{activeSlide.headline}</h1>
      <p>{activeSlide.summary}</p>
    </div>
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
  .hero-carousel-stage { padding: clamp(1.5rem, 4vw, 3rem); display: grid; gap: 1.5rem; }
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
    background: transparent;
    cursor: pointer;
    transition: transform 180ms ease, background-color 180ms ease;
  }
  .dot.active { background: var(--accent-primary); transform: scale(1.2); }
  .ctrl-btn {
    min-width: 44px;
    min-height: 44px;
    padding: 0 0.9rem;
    border-radius: 12px;
    border: 1px solid var(--border-hairline);
    background: var(--bg-surface);
    color: var(--text-primary);
    cursor: pointer;
  }
  .ctrl-btn:focus-visible, .dot:focus-visible { outline: 2px solid var(--accent-primary); outline-offset: 2px; }
</style>
```
