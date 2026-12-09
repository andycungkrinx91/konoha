# Nuxt 4.3 UI Expert & Modern UX Blueprints (Vue 3.5)

Canonical design system directives and production blueprints for **Nuxt 4.3 + Vue 3.5 (`app/pages/`, `app/layouts/`, `app/components/`)** web applications supporting all domains with **Modern Glassmorphism, Full Motion, Scroll Interaction Effects, Unique Modern Navigation Menus, Interactive Hero Banner Carousels, and Zero-Slop Quality Gates**.

---

## Core UI/UX Mandates (Nuxt 4.3 / Vue 3.5)

1. **Brief-Driven Dynamic Composition & Clean Module Configuration**:
   - Compose hero stages, sections, and file-based Nuxt routes dynamically from the 9-field design brief (`build_from_text` / `build_from_source`).
   - Keep `nuxt.config.ts` minimal without stock Nuxt UI / `@nuxtjs/tailwindcss` defaults; define custom semantic tokens (`--bg-canvas`, `--bg-surface`, `--bg-glass`, `--text-primary`, `--text-muted`, `--border-hairline`, `--accent-primary`) with WCAG AA (`>= 4.5:1`) contrast.
2. **4-Gradient Color System, Uniform Glassmorphism & Scrolled-Header Contrast**:
   - Apply non-purple 4-stop / 4-color gradient (`--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`; strictly ban ALL purple/violet/indigo/fuchsia colors and `background-blend-mode: screen` washout) via `var(--grad-*)` plus explicit `--header-scrolled-bg` / `--header-scrolled-fg` scrolled sticky header contrast (`>= 4.5:1` across `light`, `dark`, `system`).
   - Enforce **uniform frosted glass** (`backdrop-filter: blur(18px) saturate(180%)`, translucent `rgba` surface, consistent `1px` hairline border, specular `inset 0 1px 0` glow) across ALL cards (`product`, `feature`, `bento`, `metric`, `content` **and nested/inner cards**), banners, carousels, nav/popovers/menus, and mobile dock; ban plain white/opaque cards (`bg-[var(--bg-surface)]`) and ad-hoc corner tints.
3. **Full Motion Choreography (`motion-v` + `motion`), Drag Touch Safety & Runtime Hygiene**:
   - All 5 surface categories (**cards, banners, carousels, scroll effects, and menu/dock effects**) MUST animate via full Motion physics (`motion-v` `<Motion>`, `<AnimatePresence>`, `useSpring`/`useScroll` + `motion` `animate`, `inView`, `scroll`, `stagger` — see `jonin-skill/motion-nuxt` — never CSS-only `:hover` or transition effects) inside `onMounted()` with `onBeforeUnmount()` cleanup, `touch-action: none` on `@use-gesture`/drag targets, `@media (prefers-reduced-motion: reduce)`, **ban on `THREE.Clock`** (`THREE.Timer` or RAF delta), and zero console/browser/build warnings.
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
[data-theme="dark"] {
  --bg-canvas: #0c0a0a;
  --bg-surface: #151212;
  --bg-glass: rgba(18, 15, 16, 0.68);
  --text-primary: #f4efec;
  --text-muted: #c2b9b4;
  --header-scrolled-bg: rgba(12, 10, 10, 0.92);
  --header-scrolled-fg: #f4efec;
  --border-hairline: rgba(244, 239, 236, 0.18);
  --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 16px 40px rgba(0, 0, 0, 0.28);
  --accent-primary: #38bdf8;
  --grad-1: #f97316;
  --grad-2: #f43f5e;
  --grad-3: #0ea5e9;
  --grad-4: #14b8a6;
  --grad-mesh: linear-gradient(135deg, var(--grad-1) 0%, var(--grad-2) 34%, var(--grad-3) 68%, var(--grad-4) 100%);
  --grad-ambient: radial-gradient(circle at 14% 18%, color-mix(in srgb, var(--grad-1) 24%, transparent) 0%, transparent 48%), radial-gradient(circle at 86% 16%, color-mix(in srgb, var(--grad-2) 22%, transparent) 0%, transparent 46%), radial-gradient(circle at 78% 82%, color-mix(in srgb, var(--grad-3) 20%, transparent) 0%, transparent 52%), radial-gradient(circle at 18% 84%, color-mix(in srgb, var(--grad-4) 22%, transparent) 0%, transparent 50%);
  --container-max: 1300px;
  --section-pad-y: clamp(10rem, 14vw, 12.5rem);
}

[data-theme="light"] {
  --bg-canvas: #f4efec;
  --bg-surface: #ffffff;
  --bg-glass: rgba(255, 255, 255, 0.72);
  --text-primary: #0c0a0a;
  --text-muted: #475569;
  --header-scrolled-bg: rgba(244, 239, 236, 0.92);
  --header-scrolled-fg: #0c0a0a;
  --border-hairline: rgba(12, 10, 10, 0.14);
  --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 14px 36px rgba(12, 10, 10, 0.1);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg-glass: rgba(18, 15, 16, 0.68); --text-primary: #f4efec;
    --header-scrolled-bg: rgba(12, 10, 10, 0.92); --header-scrolled-fg: #f4efec;
  }
}

body {
  background-color: var(--bg-canvas);
  background-image: var(--grad-ambient);
  color: var(--text-primary);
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
  background: linear-gradient(145deg, var(--bg-glass), color-mix(in srgb, var(--bg-canvas) 62%, transparent));
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
  border: 1px solid var(--border-hairline);
  box-shadow: var(--glass-specular);
  border-radius: 20px;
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
.nav-btn { min-height: 44px; padding: 0 0.9rem; border-radius: 12px; border: 1px solid var(--border-hairline); background: var(--bg-glass); backdrop-filter: blur(18px) saturate(180%); box-shadow: var(--glass-specular); color: var(--text-primary); }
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
.bottom-dock { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(0.75rem + env(safe-area-inset-bottom)); z-index: 910; display: flex; gap: 0.35rem; padding: 0.35rem 0.65rem; border-radius: 999px; backdrop-filter: blur(18px) saturate(180%); }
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
- **Interactive `.glb` 3D Model (`@yamanaka` `primary_glb_path`)**: Wrapped in `<ClientOnly>` + `IntersectionObserver` lazy load with static poster `<img>` fallback, `THREE.Timer` + `THREE.PCFShadowMap` (never `THREE.Clock` or `PCFSoftShadowMap`), scroll-driven transform uniforms, and `onBeforeUnmount()` GPU resource disposal. Fresh independent `package.json` pinning Nuxt `4.7.1`, `three@0.187.0`, `motion@15.0.1` / `motion-v`, never `lucide-vue-next`, footer `Build by konoha`.
