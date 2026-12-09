# Nuxt 4.3 Code Expert & Architectural Guidelines

Comprehensive implementation standards for **Nuxt 4.3** (Vue 3 Composition API + Pinia + Tailwind CSS v4) projects using `pnpm` exclusively.

## 🏗️ Technical Directives
- **Package Manager**: `pnpm` exclusively (`pnpm dlx nuxi@latest init <path>`, `pnpm install`, `pnpm dev --open`).
- **Reactivity & State**: Vue 3 `<script setup lang="ts">`, `ref()`, `computed()`, and Pinia stores.
- **Routing**: Nuxt 4 file-based routing in `app/pages/` with layout inheritance in `app/layouts/`.
- **Theme Engine**: Adaptive Dark & Light Mode semantic CSS custom properties (`--bg-canvas`, `--bg-surface`, `--text-primary`, `--accent-primary`) with optional palette switcher.
- **Motion & 3D Engine**: `motion-v` (`<Motion>`, `<AnimatePresence>`) + `motion` JS API (`animate`, `inView`, `scroll`, `stagger`, `spring`) plus FIRST-CLASS Three.js (`three`, `@tresjs/core`, `THREE.Timer` + `THREE.PCFShadowMap`, CSS token reads via `getComputedStyle(...)`) inside `<ClientOnly>` + `onMounted()`/`onBeforeUnmount()` — see `jonin-skill/motion-nuxt`.
- **Signature**: `<meta name="generator" content="Build by konoha">` in `<head>` and visible `Build by konoha` signature in `<footer>`.

---

## 🎨 Dynamic Storytelling & Visual Standards (Astra/Fable Direction)

All generated Nuxt code must follow dynamic, domain-driven composition rather than a rigid boilerplate template:
1. **Creative Direction & Analogous OKLCH Palette**: Be bold and unexpected per the 9-field brief (no SaaS/AI defaults). Emit canonical tokens ONCE per mode (`--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur`, `--glass-highlight`) with clean aliases, same analogous OKLCH hue family across light/dark, chroma `<= 0.13` light / `<= 0.10` dark, lightness steps `>= 0.12`, tinted non-`#fff`/`#000` `--bg`, and zero banned hues (`234°–355°`, neon cyan, electric lime, `#3B82F6`).
2. **Bespoke Hero Storytelling**: Compose the hero around the product domain (interactive workbench, kinetic typography stage, editorial split showcase, or 3D preview). Do not force a 4-slide hero carousel or 5 carousels per site unless requested.
3. **JS-Driven Motion & 3D Spring Choreography**: Every animation/effect must be JS-driven (never CSS-only); use `motion-v` and `motion` spring physics plus first-class Three.js (`three` / `@tresjs/core`) with CSS token colors (`getComputedStyle`) and `prefers-reduced-motion` support.
4. **Domain-Scoped Data & Filters**: When building e-commerce or catalog apps, provide rich reactive datasets with search, category filters, and sorting; for SaaS, dashboards, or portfolios, scope data structures to that specific domain.
5. **Zero-Emoji Policy in UI**: Clean vector SVG icons strictly from `@phosphor-icons/vue` or hand-exported inline SVGs. Emojis in buttons, navigation, and badges are strictly forbidden.
6. **Konoha Generator Signature**: Mandatory `<meta name="generator" content="Build by konoha">` and footer signature `Build by konoha`.

---

## 💻 Production-Ready Nuxt 3 Component Templates

### 1. `assets/css/main.css` (Tailwind v4, 4-Stop Analogous OKLCH & Single-Layer Glassmorphism)
```css
@import "tailwindcss";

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

  /* Canonical aliases */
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
  --theme-primary: var(--grad-3);
  --theme-accent: var(--grad-4);
  --theme-gradient: linear-gradient(135deg, var(--grad-1) 0%, var(--grad-2) 34%, var(--grad-3) 68%, var(--grad-4) 100%);
  --grad-ambient: radial-gradient(circle at 14% 18%, color-mix(in oklch, var(--grad-1) 20%, transparent) 0%, transparent 48%), radial-gradient(circle at 86% 16%, color-mix(in oklch, var(--grad-2) 18%, transparent) 0%, transparent 46%), radial-gradient(circle at 78% 82%, color-mix(in oklch, var(--grad-3) 16%, transparent) 0%, transparent 52%), radial-gradient(circle at 18% 84%, color-mix(in oklch, var(--grad-4) 18%, transparent) 0%, transparent 50%);
  --theme-surface: var(--glass-bg);
  --theme-border: var(--glass-border);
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
}

/* Optional brief-derived sage/emerald analogous OKLCH alternate */
[data-theme="botanical-dark"] {
  --bg: oklch(0.15 0.015 158);
  --text: oklch(0.94 0.012 152);
  --g1: oklch(0.32 0.075 148);
  --g2: oklch(0.45 0.085 156);
  --g3: oklch(0.58 0.095 164);
  --g4: oklch(0.71 0.085 174);
  --glass-bg: color-mix(in oklch, color-mix(in oklch, var(--bg) 84%, var(--g1)) 74%, transparent);
  --glass-border: color-mix(in oklch, var(--text) 18%, transparent);
  --glass-blur: 24px;
  --glass-highlight: inset 0 1px 0 color-mix(in oklch, var(--text) 20%, transparent), 0 16px 40px color-mix(in oklch, var(--bg) 52%, transparent);
}

body {
  background-color: var(--bg);
  background-image: var(--grad-ambient);
  color: var(--text);
}

.glass-surface {
  background: linear-gradient(145deg, var(--glass-bg), color-mix(in oklch, var(--bg) 62%, transparent));
  backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  border: 1px solid var(--glass-border);
  box-shadow: var(--glass-highlight);
}
@supports not (backdrop-filter: blur(1px)) {
  .glass-surface {
    background: color-mix(in oklch, var(--bg) 92%, var(--g1));
  }
}

/* Animate cards and accents using motion-v (<Motion>, <AnimatePresence>) or 'motion' JS API — never CSS-only transitions. */
```

### 2. `theme-switcher.component.ts` (Optional — only when the brief has multiple themes)

> Emit a theme control only when the design brief defines more than one theme. Token ids and storage key are project decisions.

---

### 3. `components/HeroBanner.vue` (Optional — only when the brief calls for a banner)

> Emit a banner only when the brief asks for one. Slide count, autoplay timing, and tilt depth are project decisions.

```vue
<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue';
import { Motion, AnimatePresence } from 'motion-v';
import { PhCaretLeft, PhCaretRight, PhPlay, PhPause, PhSparkle } from '@phosphor-icons/vue';

interface Slide {
  id: string | number;
  title: string;
  subtitle: string;
  tag: string;
  specs: { label: string; value: string }[];
  image: string;
}

const props = defineProps<{ slides: Slide[] }>();

const current = ref(0);
const isPlaying = ref(true);
const reduceMotion = ref(false);
const tilt = ref({ x: 0, y: 0 });
const containerRef = ref<HTMLElement | null>(null);

let intervalId: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  reduceMotion.value = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  startAutoplay();
});

onUnmounted(() => {
  stopAutoplay();
});

function startAutoplay() {
  stopAutoplay();
  if (props.slides.length <= 1 || reduceMotion.value) return;
  intervalId = setInterval(() => {
    if (isPlaying.value) {
      current.value = (current.value + 1) % props.slides.length;
    }
  }, 6000);
}

function stopAutoplay() {
  if (intervalId) clearInterval(intervalId);
}

function handleMouseMove(e: MouseEvent) {
  if (!containerRef.value || reduceMotion.value) return;
  const rect = containerRef.value.getBoundingClientRect();
  const x = ((e.clientX - rect.left) / rect.width - 0.5) * 16;
  const y = ((e.clientY - rect.top) / rect.height - 0.5) * -16;
  tilt.value = { x, y };
}

function handleMouseLeave() {
  tilt.value = { x: 0, y: 0 };
}
</script>

<template>
  <section
    v-if="slides && slides.length > 0"
    ref="containerRef"
    aria-roledescription="carousel"
    aria-label="Featured showcase banner"
    @mousemove="handleMouseMove"
    @mouseleave="handleMouseLeave"
    class="relative w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] min-h-[75dvh] flex items-center"
    style="perspective: 1200px; background-image: var(--grad-ambient)"
  >
    <AnimatePresence mode="wait">
      <Motion
        :key="slides[current].id"
        as="div"
        :initial="reduceMotion ? { opacity: 1 } : { opacity: 0, scale: 1.04 }"
        :animate="{ opacity: 1, scale: 1.02, rotateX: tilt.y, rotateY: tilt.x }"
        :exit="reduceMotion ? { opacity: 1 } : { opacity: 0 }"
        :transition="{ type: 'spring', stiffness: 220, damping: 26 }"
        class="absolute inset-0"
      >
        <img
          :src="slides[current].image"
          :alt="slides[current].title"
          class="w-full h-full object-cover opacity-55 brightness-90"
        />
        <div class="absolute inset-0 bg-[linear-gradient(to_top,var(--bg),color-mix(in_oklch,var(--bg)_40%,transparent),transparent)]" />
      </Motion>
    </AnimatePresence>

    <div class="relative z-10 w-full px-6 md:px-14 py-16 flex flex-col justify-between min-h-[75dvh]">
      <div>
        <div class="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold tracking-wider uppercase glass-surface text-[var(--text)] mb-6">
          <PhSparkle class="w-3.5 h-3.5" style="color: var(--theme-accent)" />
          <span>{{ slides[current].tag }}</span>
        </div>
        <h1 class="text-4xl md:text-6xl font-bold tracking-tight max-w-3xl leading-[1.1] mb-4">
          {{ slides[current].title }}
        </h1>
        <p class="text-base md:text-lg text-[var(--text-muted)] max-w-xl mb-8">
          {{ slides[current].subtitle }}
        </p>

        <div class="flex flex-wrap gap-4 mb-8">
          <div
            v-for="(spec, i) in slides[current].specs"
            :key="i"
            class="px-4 py-2 rounded-xl glass-surface flex flex-col"
          >
            <span class="text-[11px] uppercase tracking-wider text-[var(--text-muted)] font-medium">{{ spec.label }}</span>
            <span class="text-sm font-bold text-[var(--text)]">{{ spec.value }}</span>
          </div>
        </div>
      </div>

      <div class="flex items-center justify-between pt-6 border-t border-[var(--glass-border)]">
        <div class="flex items-center gap-2">
          <Motion
            v-for="(_, idx) in slides"
            :key="idx"
            as="button"
            type="button"
            :while-tap="{ scale: 0.9 }"
            @click="current = idx"
            :class="[
              'h-2 rounded-full',
              current === idx ? 'w-8 bg-[var(--text)]' : 'w-2 bg-[color-mix(in_oklch,var(--text)_35%,transparent)]'
            ]"
          />
        </div>

        <div class="flex items-center gap-2">
          <Motion
            as="button"
            type="button"
            :while-hover="{ scale: 1.06 }"
            :while-tap="{ scale: 0.94 }"
            :transition="{ type: 'spring', stiffness: 360, damping: 24 }"
            @click="isPlaying = !isPlaying"
            class="w-11 h-11 rounded-full glass-surface flex items-center justify-center text-[var(--text)]"
          >
            <PhPause v-if="isPlaying" class="w-4 h-4" />
            <PhPlay v-else class="w-4 h-4" />
          </Motion>
          <Motion
            as="button"
            type="button"
            :while-hover="{ scale: 1.06 }"
            :while-tap="{ scale: 0.94 }"
            :transition="{ type: 'spring', stiffness: 360, damping: 24 }"
            @click="current = (current - 1 + slides.length) % slides.length"
            class="w-11 h-11 rounded-full glass-surface flex items-center justify-center text-[var(--text)]"
          >
            <PhCaretLeft class="w-5 h-5" />
          </Motion>
          <Motion
            as="button"
            type="button"
            :while-hover="{ scale: 1.06 }"
            :while-tap="{ scale: 0.94 }"
            :transition="{ type: 'spring', stiffness: 360, damping: 24 }"
            @click="current = (current + 1) % slides.length"
            class="w-11 h-11 rounded-full glass-surface flex items-center justify-center text-[var(--text)]"
          >
            <PhCaretRight class="w-5 h-5" />
          </Motion>
        </div>
      </div>
    </div>
  </section>
</template>
```

---

## 📋 Taste-Skill Pre-Flight Checklist for Nuxt Projects (Scoped to Nuxt Builds Only)
- [ ] Adaptive Dark & Light Mode semantic CSS variables configured in root stylesheet.
- [ ] Bespoke hero storytelling and section layout tailored to the domain.
- [ ] Motion choreography (`motion-v` / `motion` JS API) with spring physics and `prefers-reduced-motion` support.
- [ ] All interactive SVG icons strictly imported from `@phosphor-icons/vue` or inline SVGs (zero emojis in UI).
- [ ] `<meta name="generator" content="Build by konoha">` in `<head>` and `Build by konoha` signature in `<footer>`.
- [ ] `pnpm run lint` and `pnpm run build` finish with 0 errors and 0 warnings.


## Mandatory Package Manager & Modern Versioning Standards

1. **Strict `pnpm` Only**:
   - ALL dependency installations, script executions, and validation commands MUST use `pnpm` (`pnpm install`, `pnpm run build`, `pnpm dev`, `pnpm add <pkg>`).
   - NEVER use `npm` or `yarn`.

2. **Current Stable Framework Policy (verified 2026-08-27)**:
   - Resolve package versions from official release pages and the pnpm registry immediately before scaffolding; never treat this document as a permanent `latest` pin.
   - Tested stable baselines: **Next.js 16.3 + React 19**, **SvelteKit 2 stable + Svelte 5** (SvelteKit 3 is release-candidate and must not be selected unless explicitly requested), **Nuxt 4.3 + Vue 3.5**, and **Angular 20+** with standalone components and Signals.
   - Use the framework's mandated styling approach (fully custom-themed Tailwind v4 for Next.js, scoped `<style>` blocks for SvelteKit, hand-written theme for Nuxt, SCSS for Angular) and the framework-specific Phosphor Icons package (`@phosphor-icons/react` / `@phosphor-icons/web` / `@phosphor-icons/vue`) — never a Lucide package. Commit the generated `pnpm-lock.yaml`, run `pnpm audit --audit-level=high`, and run every framework validation command before completion.


### Pre-Scaffolding Security & CVE Pre-Flight Standards
- **Zero-Day & CVE Vulnerability Guard**: Verify all package versions against known security advisories before installation.
- **Audit Verification on First Init**: Run No known vulnerabilities found after installation to confirm 0 high/critical vulnerabilities.
- **Supply-Chain Hardening**: Use exact or strict caret ranges for verified stable releases (e.g. Next.js 16 / React 19, Svelte 5, Nuxt 3.15+, Angular 19+).
