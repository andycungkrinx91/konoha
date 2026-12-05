# Nuxt 4.3 UI Expert & Modern UX Blueprints (Vue 3.5)

Canonical design system directives and production blueprints for **Nuxt 4.3 + Vue 3.5 (`app/pages/`, `app/layouts/`, `app/components/`)** web applications supporting all domains with **Modern Glassmorphism, Full Motion, Scroll Interaction Effects, Unique Modern Navigation Menus, Interactive Hero Banner Carousels, and Zero-Slop Quality Gates**.

---

## Core UI/UX Mandates (Nuxt 4.3 / Vue 3.5)

1. **Brief-Driven Dynamic Composition & Clean Module Configuration**:
   - Compose hero stages, sections, and file-based Nuxt routes dynamically from the 9-field design brief (`build_from_text` / `build_from_source`).
   - Keep `nuxt.config.ts` minimal without stock Nuxt UI / `@nuxtjs/tailwindcss` defaults; define custom semantic tokens (`--bg-canvas`, `--bg-surface`, `--bg-glass`, `--text-primary`, `--text-muted`, `--border-hairline`, `--accent-primary`) with WCAG AA (`>= 4.5:1`) contrast.
2. **Modern Glassmorphism**:
   - Apply translucent frosted glass (`backdrop-filter: blur(14px)`), crisp 1px hairline borders, and subtle foreground elevation selectively to focal surfaces (1-2 key cards/drawers/navigation bar).
3. **Full Motion & Modern Scroll Interaction Effects**:
   - Combine `motion-v` (`<Motion>`, `<AnimatePresence>`) with the official `'motion'` JS API (`animate`, `inView`, `scroll`, `stagger`, `spring` — see `jonin-skill/motion-nuxt`) using GPU `transform`/`opacity` transitions inside `onMounted()` and cleaned up in `onBeforeUnmount()`.
   - Implement scroll reveal staggers, a live reading scroll progress bar, sticky glass navbar response, and subtle transform parallax with zero CLS and `@media (prefers-reduced-motion: reduce)` fallbacks.
4. **Unique Modern Navigation Menu**:
   - Craft a distinct frosted glass command capsule + contextual drawer with `>= 44x44px` tap targets, `Escape`/keyboard support, and zero duplicated navigation trees across viewports.
5. **Interactive Hero Banner Carousel**:
   - Implement `aria-roledescription="carousel"`, real prev/next buttons, clickable slide dot indicators, `ArrowLeft`/`ArrowRight` keyboard controls, touch swipe gestures, hover/focus pause, smooth transitions, and `prefers-reduced-motion` guard.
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
  --bg-glass: rgba(21, 18, 18, 0.78);
  --text-primary: #f4efec;
  --text-muted: #c2b9b4;
  --border-hairline: rgba(244, 239, 236, 0.14);
  --accent-primary: #38bdf8;
  --grad-1: var(--theme-grad-1, #f97316);
  --grad-2: var(--theme-grad-2, #ec4899);
  --grad-3: var(--theme-grad-3, #6366f1);
  --grad-4: var(--theme-grad-4, #14b8a6);
  --container-max: 1300px;
  --section-pad-y: clamp(10rem, 14vw, 12.5rem);
}

[data-theme="light"] {
  --bg-canvas: #f4efec;
  --bg-surface: #ffffff;
  --bg-glass: rgba(255, 255, 255, 0.78);
  --text-primary: #0c0a0a;
  --text-muted: #475569;
  --border-hairline: rgba(12, 10, 10, 0.12);
}

.bento-matrix {
  max-width: var(--container-max);
  margin: 0 auto;
  padding-block: var(--section-pad-y);
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1.5rem;
}

.glass-surface {
  background: var(--bg-glass);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  border: 1px solid var(--border-hairline);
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

    <nav v-if="drawerOpen" id="nuxt-mobile-drawer" aria-label="Mobile menu" class="glass-surface mobile-drawer">
      <NuxtLink
        v-for="item in links"
        :key="item.to"
        :to="item.to"
        class="drawer-item"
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
    <div v-if="activeSlide" class="slide-content" aria-live="polite">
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
```

### Blueprint 4: Nuxt 4 Route Transition (`nuxt.config.ts`), Mobile Docking Bar, 3-Theme Zero-FOUC & Dynamic Error (`error.vue`) / `.glb` Viewer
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
