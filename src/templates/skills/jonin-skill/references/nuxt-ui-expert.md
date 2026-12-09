# Nuxt 4.3 UI Expert & Modern UX Blueprints (Vue 3.5)

Canonical design system directives and production blueprints for **Nuxt 4.3 + Vue 3.5 (`app/pages/`, `app/layouts/`, `app/components/`)** web applications supporting all domains with **Modern Glassmorphism, Full Motion, Scroll Interaction Effects, Unique Modern Navigation Menus, Interactive Hero Banner Carousels, and Zero-Slop Quality Gates**.

---

## Core UI/UX Mandates (Nuxt 4.3 / Vue 3.5)

1. **Creative Direction & Clean Module Configuration**:
   - Be as creative, bold, and unexpected as possible in layout, motion, interaction, and visual effects tailored to the 9-field design brief (`build_from_text` / `build_from_source`); reject SaaS/AI template defaults, with no restrictions on effect types, choreography, or composition beyond technical, color, and glass guardrails.
   - Keep `nuxt.config.ts` minimal without stock Nuxt UI / `@nuxtjs/tailwindcss` defaults; define canonical tokens (`--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur`, `--glass-highlight`) with clean aliases and WCAG AA (`>= 4.5:1` / `>= 3:1` large) contrast against the worst-case gradient stop.
2. **4-Stop Analogous OKLCH Palette, Single-Layer Glassmorphism & Scrolled-Header Contrast**:
   - Emit canonical tokens ONCE per mode (`--glass-blur`: `20px` light / `24px` dark) with clean aliases (`--grad-1: var(--g1)`..`--grad-4: var(--g4)`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas: var(--bg)`, `--text-primary: var(--text)`, `--bg-glass: var(--glass-bg)`, `--border-hairline: var(--glass-border)`), same analogous OKLCH hue family across light/dark (chroma `<= 0.13` light / `<= 0.10` dark, monotonic lightness steps `>= 0.12`, tinted non-`#fff`/`#000` `--bg`), plus explicit `--header-scrolled-bg` / `--header-scrolled-fg`. Strictly ban hues `255°–355°` & `234°–255°` (`purple`, `violet`, `indigo`, `magenta`, `fuchsia`, `orchid`, `hot pink`, `lavender`, `lilac`, `periwinkle`, `royal blue`), neon cyan (`185°–215°`, `C > 0.14`), electric lime, default SaaS blue (`#3B82F6` & neighbors), banned combos (`orange->pink`, `teal->purple`, `cyan->magenta`, complementary pairs), and `background-blend-mode: screen` washout.
   - Enforce **single-layer glassmorphism** (`backdrop-filter: blur(var(--glass-blur)) saturate(180%)`, translucent `color-mix(in oklch, ...)` `--glass-bg`, `1px` `--glass-border`, `inset 0 1px 0` `--glass-highlight`, `@supports not (backdrop-filter: blur(1px))` solid fallback, real tonal variation behind glass) across top-level cards, banners, carousels, nav/popovers/menus, and mobile dock. Strictly enforce **NO glass stacked on glass**, **no colored glow / no neon outline**, and ban plain opaque `bg-white` cards or ad-hoc corner tints.
3. **JS-Driven Choreography (`motion-v` + `motion`), First-Class Three.js & Runtime Hygiene**:
   - Every animation and visual effect MUST be JS-driven (never CSS-only `:hover` or `transition:` alone): `motion-v` `<Motion>`, `<AnimatePresence>`, `useSpring`/`useScroll` + `motion` (`animate`, `inView`, `scroll`, `stagger` — see `jonin-skill/motion-nuxt`), Web Animations API, `requestAnimationFrame`, Canvas, WebGL/Three.js, or SVG scripting (CSS is supporting only) inside `onMounted()` with `onBeforeUnmount()` cleanup. Read palette values from CSS variable tokens (`getComputedStyle` or `var(--...)`) — NEVER hardcode colors in JS. Three.js (`three`, `@tresjs/core`) + WebGL + Canvas are FIRST-CLASS supported in Nuxt (`<ClientOnly>` + `onMounted()`/`onBeforeUnmount()`, `THREE.Timer` or RAF delta + `THREE.PCFShadowMap`; ban `THREE.Clock` and `PCFSoftShadowMap`). Enforce `touch-action: none` on `@use-gesture`/drag targets, `@media (prefers-reduced-motion: reduce)`, and zero console/build warnings.
4. **Seeded Desktop Nav + Mobile-Only Bottom Dock (Zero Hamburger)**:
   - Follow seeded `desktop_nav_pattern` (`floating-frosted-capsule`, `split-command-pill`, `compact-side-rail`, `editorial-popover-bar` — `14px-16px` / `0.9375rem`, `>= 44x44px`, `Escape`/keyboard, zero duplicate nav DOM). On mobile (`< 768px`), render ONLY mobile-only `data-bottom-dock` (`md:hidden` / `display: none` at `>= 768px` so never visible on desktop); strictly ban hamburger toggles, mobile drawers, slide-out menus, and oversized full-screen display-font menu overlays (`>= 24px` nav links or `100vh`/`inset: 0`).
5. **Full-Width Photographic Hero Banner Carousel & Frameless 3D**:
   - Hero banner must be full-width edge-to-edge (`w-full`, `min-height: 78dvh`, no `max-width`/boxed/rounded card wrapper) and render a full-bleed photographic `<img>` banner (`object-cover`; ban boxed SVG placeholder cards); hero 3D object renders transparent and frameless proportional to slides (no box, border, opaque bg, or white panel). Enforce `>= 4` slides, `aria-roledescription="carousel"`, prev/next, dots, `ArrowLeft`/`ArrowRight`, swipe, pause, and reduced-motion guard.
6. **Konoha Signature, Real-Time Dev & Zero-Slop Gate**:
   - Include `<meta name="generator" content="Build by konoha">` via `useHead({ meta: [{ name: 'generator', content: 'Build by konoha' }] })` and visible `Build by konoha` in `<footer>`.
   - Use `@phosphor-icons/vue` or hand-exported inline SVGs (never `lucide-vue-next`, zero emojis).
   - Preview live with `konoha dev` / `rtk pnpm dev` (`live_browser_monitor`), verify `pnpm audit --audit-level=high` (`0` critical/high CVEs), `rtk npx aislop scan --changes` (`100/100`), and `pnpm run lint && pnpm run build` (`0` errors, `0` warnings).

---

## Canonical Production Blueprints (Nuxt 4.3 / Vue 3.5)

### Blueprint 1: `app/app.vue` & `app/assets/tokens.css` (Signature Meta, Glass Surface & Scroll Safety)

```vue
<script setup lang="ts">
useHead({
  meta: [{ name: 'generator', content: 'Build by konoha' }]
});
</script>

<template>
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
</template>
```

```css
/* app/assets/tokens.css */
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

.bento-matrix {
  max-width: var(--container-max);
  margin: 0 auto;
  padding-block: var(--section-pad-y);
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1.5rem;
}

.glass-surface,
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
.nav-btn {
  background: linear-gradient(145deg, var(--glass-bg), color-mix(in oklch, var(--bg) 62%, transparent));
  backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  border: 1px solid var(--glass-border);
  box-shadow: var(--glass-highlight);
  border-radius: 20px;
}
@supports not (backdrop-filter: blur(1px)) {
  .glass-surface,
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
  .nav-btn {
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

### Blueprint 2: `app/components/SignatureGlassNav.vue` (Floating Glass Capsule + Scroll Progress)

```vue
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Motion, useScroll, useSpring } from 'motion-v';
import { useRoute } from '#imports';

export interface NavItem {
  label: string;
  to: string;
}

defineProps<{
  brandName: string;
  links: NavItem[];
}>();

const route = useRoute();
const scrolled = ref(false);
const { scrollYProgress } = useScroll();
const scaleX = useSpring(scrollYProgress, { stiffness: 260, damping: 28 });

function syncScroll(): void {
  scrolled.value = window.scrollY > 18;
}

onMounted(() => {
  syncScroll();
  window.addEventListener('scroll', syncScroll, { passive: true });
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', syncScroll);
});
</script>

<template>
  <header class="nav-wrap" :class="{ scrolled }">
    <Motion as="div" class="scroll-progress" :style="{ scaleX, backgroundImage: 'var(--grad-mesh)' }" aria-hidden="true" />
    <Motion
      as="div"
      class="nav-capsule"
      :style="scrolled ? { background: 'var(--header-scrolled-bg)', color: 'var(--header-scrolled-fg)' } : undefined"
    >
      <NuxtLink to="/" class="brand">{{ brandName }}</NuxtLink>

      <nav aria-label="Primary navigation" class="desktop-nav">
        <Motion v-for="item in links" :key="item.to" as="div" :while-hover="{ scale: 1.04 }" :while-tap="{ scale: 0.96 }" :transition="{ type: 'spring', stiffness: 360, damping: 24 }">
          <NuxtLink :to="item.to" class="nav-item relative" :aria-current="route.path === item.to ? 'page' : undefined">
            <Motion v-if="route.path === item.to" layout-id="nav-active-pill" as="span" style="background-image: var(--grad-mesh)" class="nav-active-bg" />
            {{ item.label }}
          </NuxtLink>
        </Motion>
      </nav>
    </Motion>
  </header>
</template>
```

### Blueprint 3: `app/components/InteractiveHeroBannerCarousel.vue`

```vue
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Motion, AnimatePresence, useScroll, useTransform } from 'motion-v';
import { stagger, spring } from 'motion';

export interface ShowcaseSlide {
  id: string;
  tag: string;
  title: string;
  summary: string;
  image: string;
  imageAlt: string;
}

const props = withDefaults(defineProps<{
  slides: ShowcaseSlide[];
  intervalMs?: number;
}>(), {
  intervalMs: 3400
});

const activeIndex = ref(0);
const paused = ref(false);
const touchStartX = ref<number | null>(null);
const stageRef = ref<HTMLElement | null>(null);
const reduceMotion = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;

const { scrollYProgress } = useScroll({ target: stageRef });
const parallaxY = useTransform(scrollYProgress, [0, 1], ['0%', '12%']);
const activeSlide = computed(() => props.slides[activeIndex.value] ?? null);

function goTo(idx: number): void {
  if (!props.slides.length) return;
  activeIndex.value = ((idx % props.slides.length) + props.slides.length) % props.slides.length;
}

function step(delta: number): void {
  goTo(activeIndex.value + delta);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    step(1);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    step(-1);
  }
}

function onTouchStart(event: TouchEvent): void {
  touchStartX.value = event.touches[0]?.clientX ?? null;
}

function onTouchEnd(event: TouchEvent): void {
  if (touchStartX.value === null) return;
  const dx = (event.changedTouches[0]?.clientX ?? touchStartX.value) - touchStartX.value;
  if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
  touchStartX.value = null;
}

onMounted(() => {
  if (props.slides.length <= 1) return;
  reduceMotion.value = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion.value) return;
  timer = setInterval(() => {
    if (!paused.value) step(1);
  }, props.intervalMs);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <section
    ref="stageRef"
    class="hero-stage w-full"
    aria-roledescription="carousel"
    aria-label="Featured showcase highlights"
    tabindex="0"
    @keydown="onKeydown"
    @mouseenter="paused = true"
    @mouseleave="paused = false"
    @focusin="paused = true"
    @focusout="paused = false"
    @touchstart.passive="onTouchStart"
    @touchend="onTouchEnd"
  >
    <AnimatePresence mode="wait">
      <Motion
        v-if="activeSlide"
        :key="activeSlide.id"
        as="div"
        :initial="reduceMotion ? {} : { opacity: 0, scale: 1.03 }"
        :animate="{ opacity: 1, scale: 1 }"
        :exit="reduceMotion ? {} : { opacity: 0, scale: 0.985 }"
        :transition="{ type: 'spring', stiffness: 240, damping: 26, delay: stagger(0.05) }"
        class="slide-content slide-3d"
        aria-live="polite"
      >
        <Motion as="div" :style="reduceMotion ? {} : { y: parallaxY }" class="hero-media">
          <img class="hero-banner-img" :src="activeSlide.image" :alt="activeSlide.imageAlt || activeSlide.title" />
        </Motion>
        <div class="hero-overlay">
          <span class="slide-tag">{{ activeSlide.tag }}</span>
          <h1>{{ activeSlide.title }}</h1>
          <p>{{ activeSlide.summary }}</p>
        </div>
      </Motion>
    </AnimatePresence>

    <div class="carousel-controls">
      <div role="tablist" aria-label="Slide selector" class="slide-dots">
        <Motion
          v-for="(slide, idx) in slides"
          :key="slide.id"
          as="button"
          type="button"
          role="tab"
          :while-hover="reduceMotion ? {} : { scale: 1.15 }"
          :while-tap="reduceMotion ? {} : { scale: 0.95 }"
          :transition="{ type: spring, stiffness: 360, damping: 26 }"
          :aria-selected="idx === activeIndex"
          :aria-label="`Slide ${idx + 1}: ${slide.title}`"
          class="dot-btn"
          :class="{ active: idx === activeIndex }"
          @click="goTo(idx)"
        />
      </div>
      <div class="arrow-controls">
        <Motion as="button" type="button" class="nav-btn" :while-hover="{ scale: 1.04 }" :while-tap="{ scale: 0.95 }" aria-label="Previous slide" @click="step(-1)">Prev</Motion>
        <Motion as="button" type="button" class="nav-btn" :while-hover="{ scale: 1.04 }" :while-tap="{ scale: 0.95 }" aria-label="Next slide" @click="step(1)">Next</Motion>
      </div>
    </div>
  </section>
</template>

<style scoped>
.hero-stage { position: relative; width: 100%; min-height: 78dvh; overflow: hidden; display: grid; align-content: end; perspective: 1200px; transform-style: preserve-3d; padding: clamp(2rem, 5vw, 4rem); }
.hero-media { position: absolute; inset: 0; z-index: 0; }
.hero-banner-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.hero-overlay, .carousel-controls { position: relative; z-index: 1; }
.nav-btn { min-height: 44px; padding: 0 0.9rem; border-radius: 12px; border: 1px solid var(--glass-border); background: var(--glass-bg); backdrop-filter: blur(var(--glass-blur)) saturate(180%); -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%); box-shadow: var(--glass-highlight); color: var(--text); }
</style>
```

### Blueprint 4: Light/Dark/System Toggle & Mobile-Only Frosted Bottom Dock (`app/components/ThemeAndDock.vue`)
```vue
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Motion } from 'motion-v';
defineProps<{ items: Array<{ to: string; label: string }> }>();
type ThemeMode = 'light' | 'dark' | 'system';
const theme = ref<ThemeMode>('system');
function applyTheme(mode: ThemeMode): void {
  const resolved = mode === 'system'
    ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : mode;
  document.documentElement.dataset.theme = resolved;
}
const onSystemChange = (): void => { if (theme.value === 'system') applyTheme('system'); };
onMounted(() => {
  const raw = localStorage.getItem('konoha-theme');
  const saved: ThemeMode = raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
  theme.value = saved;
  applyTheme(saved);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', onSystemChange);
});
onBeforeUnmount(() => {
  window.matchMedia('(prefers-color-scheme: dark)').removeEventListener('change', onSystemChange);
});
function cycleTheme(): void {
  const order: ThemeMode[] = ['light', 'dark', 'system'];
  theme.value = order[(order.indexOf(theme.value) + 1) % order.length];
  localStorage.setItem('konoha-theme', theme.value);
  applyTheme(theme.value);
}
</script>
<template>
  <button type="button" data-theme-toggle :aria-pressed="theme === 'light'" aria-label="Cycle light, dark, or system theme" class="glass-surface theme-pill" @click="cycleTheme">
    Theme: {{ theme }}
  </button>
  <nav data-bottom-dock aria-label="Bottom quick navigation" class="bottom-dock glass-surface">
    <Motion v-for="item in items" :key="item.to" as="div" :while-hover="{ scale: 1.06, y: -2 }" :while-tap="{ scale: 0.94 }" :transition="{ type: 'spring', stiffness: 360, damping: 24 }">
      <NuxtLink :to="item.to" class="dock-link">{{ item.label }}</NuxtLink>
    </Motion>
  </nav>
</template>
<style scoped>
.theme-pill { min-height: 44px; padding: 0 1rem; border-radius: 999px; font-size: 0.9375rem; color: var(--text-primary); cursor: pointer; }
.bottom-dock { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(0.75rem + env(safe-area-inset-bottom)); z-index: 910; display: flex; gap: 0.35rem; padding: 0.35rem 0.65rem; border-radius: 999px; backdrop-filter: blur(var(--glass-blur)) saturate(180%); -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%); }
@media (min-width: 768px) { .bottom-dock { display: none; } }
.dock-link { min-height: 44px; display: inline-flex; align-items: center; padding: 0 0.85rem; font-size: 0.9375rem; color: var(--text-primary); text-decoration: none; border-radius: 999px; }
</style>
```

### Blueprint 5: Nuxt 4 Route Transition (`nuxt.config.ts`), Safe-Area (`pb-20`), & Dynamic Error (`error.vue`) / `.glb` Viewer
```ts
// nuxt.config.ts
export default defineNuxtConfig({
  app: {
    pageTransition: { name: 'konoha-curtain', mode: 'out-in' },
    head: {
      meta: [{ name: 'generator', content: 'Build by konoha' }],
      htmlAttrs: { 'data-scroll-behavior': 'smooth' },
      script: [{ innerHTML: "(() => { const s = localStorage.getItem('konoha-theme') || 'system'; const d = s === 'dark' || (s === 'system' && matchMedia('(prefers-color-scheme: dark)').matches); document.documentElement.dataset.theme = d ? 'dark' : 'light'; })()" }]
    }
  }
});
```
- **Transition Curve**: `.konoha-curtain-enter-active, .konoha-curtain-leave-active { transition: transform 1000ms cubic-bezier(.63, 0, .22, 1), opacity 600ms ease; }` with `@media (prefers-reduced-motion: reduce)` instant bypass.
- **Docking Mobile Nav (`app/components/MobileBottomNav.vue`)**: Fixed bottom navigation bar for viewports `< 768px` (`@media (min-width: 768px) { display: none; }`), animated Phosphor icons (`@phosphor-icons/vue`), `>= 44x44px` hit areas, safe-area inset + `pb-20` layout clearance.
- **Artistic `app/error.vue`**: Dynamic visual stage inspecting `props.error?.statusCode` (`404` editorial void sculpture vs `500` recovery telemetry) styled with `.glass-surface` and `var(--grad-*)`.
- **Interactive `.glb` & First-Class Three.js (`@tresjs/core` / `three` + `@yamanaka` `primary_glb_path`)**: Three.js, `@tresjs/core`, WebGL, and Canvas are FIRST-CLASS supported in Nuxt (`<ClientOnly>` + `onMounted()`/`onBeforeUnmount()`). Lazy-load inside `<ClientOnly>` + `IntersectionObserver` with static poster `<img>` fallback, `THREE.Timer` + `THREE.PCFShadowMap` (ban `THREE.Clock` / `PCFSoftShadowMap`), reading CSS colors via `getComputedStyle(document.documentElement)` (never hardcode colors in JS), scroll-driven transform uniforms, and `onBeforeUnmount()` GPU resource disposal. Fresh independent `package.json` pinning Nuxt `4.7.1`, `three@0.187.0`, `motion@15.0.1` / `motion-v`, never `lucide-vue-next`, footer `Build by konoha`.
