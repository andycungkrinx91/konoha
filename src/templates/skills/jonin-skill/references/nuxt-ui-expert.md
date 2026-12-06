# Nuxt 4.3 UI Expert & Modern UX Blueprints (Vue 3.5)

Canonical design system directives and production blueprints for **Nuxt 4.3 + Vue 3.5 (`app/pages/`, `app/layouts/`, `app/components/`)** web applications supporting all domains with **Modern Glassmorphism, Full Motion, Scroll Interaction Effects, Unique Modern Navigation Menus, Interactive Hero Banner Carousels, and Zero-Slop Quality Gates**.

---

## Core UI/UX Mandates (Nuxt 4.3 / Vue 3.5)

1. **Brief-Driven Dynamic Composition & Clean Module Configuration**:
   - Compose hero stages, sections, and file-based Nuxt routes dynamically from the 9-field design brief (`build_from_text` / `build_from_source`).
   - Keep `nuxt.config.ts` minimal without stock Nuxt UI / `@nuxtjs/tailwindcss` defaults; define custom semantic tokens (`--bg-canvas`, `--bg-surface`, `--bg-glass`, `--text-primary`, `--text-muted`, `--border-hairline`, `--accent-primary`) with WCAG AA (`>= 4.5:1`) contrast.
2. **4-Gradient Color System, Uniform Glassmorphism & Scrolled-Header Contrast**:
   - Apply 4-stop / 4-color gradient (`--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`) plus explicit `--header-scrolled-bg` / `--header-scrolled-fg` scrolled sticky header contrast (`>= 4.5:1` across `light`, `dark`, `system`).
   - Enforce **uniform frosted glass** (`backdrop-filter: blur(18px) saturate(180%)`, translucent `rgba` surface, consistent `1px` hairline border, specular `inset 0 1px 0` glow) across ALL cards (`product`, `feature`, `bento`, `metric`, `content` **and nested/inner cards**), nav, and dock; ban plain white/opaque cards and ad-hoc corner tints.
3. **Full Card Motion, Drag Touch Safety & Runtime Hygiene**:
   - Every card animates natively via Vue `<Transition>`/`<TransitionGroup>`, `motion-v`, `@vueuse/motion`, or CSS spring (`animate`, `inView`, `scroll`, `stagger` — see `jonin-skill/motion-nuxt`) inside `onMounted()` with `onBeforeUnmount()` cleanup, `touch-action: none` on `@use-gesture`/drag targets, `@media (prefers-reduced-motion: reduce)`, **ban on `THREE.Clock`** (`THREE.Timer` or RAF delta), and zero console/browser/build warnings.
4. **Seeded Desktop Nav + Mobile-Only Bottom Dock (Zero Hamburger)**:
   - Follow seeded `desktop_nav_pattern` (`floating-frosted-capsule`, `split-command-pill`, `compact-side-rail`, `editorial-popover-bar` — `14px-16px` / `0.9375rem`, `>= 44x44px`, `Escape`/keyboard, zero duplicate nav DOM). On mobile (`< 768px`), render ONLY mobile-only `data-bottom-dock` (`md:hidden` / `display: none` at `>= 768px` so never visible on desktop); strictly ban hamburger toggles, mobile drawers, slide-out menus, and oversized full-screen display-font menu overlays (`>= 24px` nav links or `100vh`/`inset: 0`).
5. **Full-Width Interactive Hero Banner Carousel & Frameless 3D**:
   - Hero banner must be full-width edge-to-edge (`w-full`, no `max-width`/boxed/rounded wrapper); hero 3D object renders transparent and frameless proportional to slides (no box, border, opaque bg, or white panel). Enforce `>= 4` slides, `aria-roledescription="carousel"`, prev/next, dots, `ArrowLeft`/`ArrowRight`, swipe, pause, and reduced-motion guard.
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
  --border-hairline: rgba(244, 239, 236, 0.18);
  --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 16px 40px rgba(0, 0, 0, 0.28);
  --accent-primary: #38bdf8;
  --grad-1: #f97316;
  --grad-2: #ec4899;
  --grad-3: #6366f1;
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
  --border-hairline: rgba(12, 10, 10, 0.14);
  --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 14px 36px rgba(12, 10, 10, 0.1);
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
.feature-card {
  background: linear-gradient(145deg, var(--bg-glass), color-mix(in srgb, var(--bg-canvas) 62%, transparent));
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
  border: 1px solid var(--border-hairline);
  box-shadow: var(--glass-specular);
  border-radius: 20px;
  transition: transform 400ms cubic-bezier(0.16, 1, 0.3, 1);
}
.glass-surface:hover { transform: scale(1.07); }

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
const progress = ref(0);
const drawerOpen = ref(false);

function syncScroll(): void {
  const maxY = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  scrolled.value = window.scrollY > 18;
  progress.value = Math.min(1, Math.max(0, window.scrollY / maxY));
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && drawerOpen.value) drawerOpen.value = false;
}

onMounted(() => {
  syncScroll();
  window.addEventListener('scroll', syncScroll, { passive: true });
  window.addEventListener('keydown', onKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', syncScroll);
  window.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <header class="nav-wrap" :class="{ scrolled }">
    <div class="scroll-progress" :style="{ transform: `scaleX(${progress})` }" aria-hidden="true" />
    <div class="nav-capsule">
      <NuxtLink to="/" class="brand">{{ brandName }}</NuxtLink>

      <nav aria-label="Primary navigation" class="desktop-nav">
        <NuxtLink
          v-for="item in links"
          :key="item.to"
          :to="item.to"
          class="nav-item"
          :aria-current="route.path === item.to ? 'page' : undefined"
        >
          {{ item.label }}
        </NuxtLink>
      </nav>

      <button
        type="button"
        class="drawer-btn"
        :aria-expanded="drawerOpen"
        aria-controls="nuxt-mobile-drawer"
        @click="drawerOpen = !drawerOpen"
      >
        {{ drawerOpen ? 'Close' : 'Menu' }}
      </button>
    </div>

    <nav v-if="drawerOpen" id="nuxt-mobile-drawer" aria-label="Mobile menu" class="glass-surface mobile-drawer" style="max-width: 20rem; margin: 0.5rem 0 0 auto; font-size: 0.9375rem;">
      <NuxtLink
        v-for="item in links"
        :key="item.to"
        :to="item.to"
        class="drawer-item"
        style="min-height: 44px; font-size: 0.9375rem;"
        @click="drawerOpen = false"
      >
        {{ item.label }}
      </NuxtLink>
    </nav>
  </header>
</template>
```

### Blueprint 3: `app/components/InteractiveHeroBannerCarousel.vue`

```vue
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

export interface ShowcaseSlide {
  id: string;
  tag: string;
  title: string;
  summary: string;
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
let timer: ReturnType<typeof setInterval> | null = null;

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
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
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
    class="glass-surface hero-stage"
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
    <div v-if="activeSlide" :key="activeSlide.id" class="slide-content slide-3d" aria-live="polite">
      <span class="slide-tag">{{ activeSlide.tag }}</span>
      <h1>{{ activeSlide.title }}</h1>
      <p>{{ activeSlide.summary }}</p>
    </div>

    <div class="carousel-controls">
      <div role="tablist" aria-label="Slide selector" class="slide-dots">
        <button
          v-for="(slide, idx) in slides"
          :key="slide.id"
          type="button"
          role="tab"
          :aria-selected="idx === activeIndex"
          :aria-label="`Slide ${idx + 1}: ${slide.title}`"
          class="dot-btn"
          :class="{ active: idx === activeIndex }"
          @click="goTo(idx)"
        />
      </div>
      <div class="arrow-controls">
        <button type="button" class="nav-btn" aria-label="Previous slide" @click="step(-1)">Prev</button>
        <button type="button" class="nav-btn" aria-label="Next slide" @click="step(1)">Next</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.hero-stage { perspective: 1200px; transform-style: preserve-3d; }
.slide-3d { transform: perspective(1200px) rotateY(0deg) translateZ(0); animation: nuxtSlide3d 520ms cubic-bezier(0.16, 1, 0.3, 1); }
@keyframes nuxtSlide3d { from { opacity: 0.45; transform: perspective(1200px) rotateY(7deg) translateZ(-28px); } to { opacity: 1; transform: perspective(1200px) rotateY(0deg) translateZ(0); } }
</style>
```

### Blueprint 4: Dark/Light Toggle & Frosted Bottom Dock (`app/components/ThemeAndDock.vue`)
```vue
<script setup lang="ts">
import { onMounted, ref } from 'vue';
defineProps<{ items: Array<{ to: string; label: string }> }>();
const theme = ref<'dark' | 'light'>('dark');
onMounted(() => {
  const saved = localStorage.getItem('konoha-theme') === 'light' ? 'light' : 'dark';
  theme.value = saved;
  document.documentElement.dataset.theme = saved;
});
function toggleTheme(): void {
  theme.value = theme.value === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme.value;
  localStorage.setItem('konoha-theme', theme.value);
}
</script>
<template>
  <button type="button" data-theme-toggle :aria-pressed="theme === 'light'" aria-label="Toggle dark or light theme" class="glass-surface theme-pill" @click="toggleTheme">
    {{ theme === 'dark' ? 'Light mode' : 'Dark mode' }}
  </button>
  <nav data-bottom-dock aria-label="Bottom quick navigation" class="bottom-dock glass-surface">
    <NuxtLink v-for="item in items" :key="item.to" :to="item.to" class="dock-link">{{ item.label }}</NuxtLink>
  </nav>
</template>
<style scoped>
.theme-pill { min-height: 44px; padding: 0 1rem; border-radius: 999px; font-size: 0.9375rem; color: var(--text-primary); cursor: pointer; }
.bottom-dock { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(0.75rem + env(safe-area-inset-bottom)); z-index: 910; display: flex; gap: 0.35rem; padding: 0.35rem 0.65rem; border-radius: 999px; backdrop-filter: blur(18px) saturate(180%); }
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
      script: [{ innerHTML: "(() => { const s = localStorage.getItem('konoha-theme') || 'system'; const d = s === 'dark' || (s === 'system' && matchMedia('(prefers-color-scheme: dark)').matches); document.documentElement.dataset.theme = d ? 'dark' : 'light'; })()" }]
    }
  }
});
```
- **Transition Curve**: `.konoha-curtain-enter-active, .konoha-curtain-leave-active { transition: transform 1000ms cubic-bezier(.63, 0, .22, 1), opacity 600ms ease; }` with `@media (prefers-reduced-motion: reduce)` instant bypass.
- **Docking Mobile Nav (`app/components/MobileBottomNav.vue`)**: Fixed bottom navigation bar for viewports `<= 960px`, animated Phosphor icons (`@phosphor-icons/vue`), `>= 44x44px` hit areas, safe-area inset + `pb-20` layout clearance.
- **Artistic `app/error.vue`**: Dynamic visual stage inspecting `props.error?.statusCode` (`404` editorial void sculpture vs `500` recovery telemetry) styled with `.glass-surface` and `var(--grad-*)`.
- **Interactive `.glb` 3D Model (`@yamanaka` `primary_glb_path`)**: Wrapped in `<ClientOnly>` + `IntersectionObserver` lazy load with static poster `<img>` fallback, scroll-driven transform uniforms, and `onBeforeUnmount()` GPU resource disposal. Fresh independent `package.json` pinning Nuxt `4.7.1`, `three@0.187.0`, `motion@15.0.1` / `motion-v`, never `lucide-vue-next`, footer `Build by konoha`.
