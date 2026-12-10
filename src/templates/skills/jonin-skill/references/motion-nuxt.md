---
name: motion-nuxt
description: Verified Motion implementation reference for Nuxt 4 and Vue 3.5 — declarative motion-v components, imperative motion JS API (animate, scroll, inView, stagger, spring), SSR-safe lifecycle hooks, and reduced-motion accessibility.
tags:
  - motion
  - nuxt
  - vue-3
  - motion-v
  - animation
---

# Motion for Nuxt 4 & Vue 3.5 (`motion-v` & `motion` JS API)

Use this reference for all **Nuxt 4 / Vue 3.5** builds. Vue and Nuxt projects combine the declarative `motion-v` component suite (`<Motion>`, `<AnimatePresence>`) with the official `motion` JS engine (`animate`, `inView`, `scroll`, `stagger`, `spring`) for zero-overhead DOM and SVG choreography. Every animation and visual effect MUST be JS-driven (never CSS-only; CSS is supporting only), and Three.js (`three`, `@tresjs/core`) + WebGL + Canvas are FIRST-CLASS supported (`<ClientOnly>` + `onMounted()`/`onBeforeUnmount()`, `THREE.Timer` + `THREE.PCFShadowMap`, banning `THREE.Clock`/`PCFSoftShadowMap`, reading palette colors via `getComputedStyle(...)`).

## 1. Installation & SSR Safety

```bash
rtk pnpm add motion motion-v three @types/three @tresjs/core --silent
```

- **SSR & Hydration Guard**: Always run imperative `animate()`, `inView()`, and `scroll()` calls inside `onMounted()` and clean up returned controls inside `onBeforeUnmount()` so SSR HTML and client hydration match 100%.

---

## 2. Declarative Hero & Staggered Cards with `motion-v`

```vue
<script setup lang="ts">
import { Motion, AnimatePresence } from 'motion-v';
import { ref } from 'vue';

interface MetricCard {
  id: string;
  label: string;
  value: string;
  delta: string;
}

defineProps<{
  eyebrow: string;
  title: string;
  subtitle: string;
  metrics: MetricCard[];
}>();

const activeId = ref<string | null>(null);
</script>

<template>
  <section class="relative min-h-[100dvh] flex flex-col justify-center py-24 px-6">
    <Motion
      as="span"
      :initial="{ opacity: 0, y: 16 }"
      :animate="{ opacity: 1, y: 0 }"
      :transition="{ type: 'spring', stiffness: 300, damping: 24 }"
      class="inline-flex items-center gap-2 text-xs uppercase tracking-widest text-[var(--accent-primary)]"
    >
      {{ eyebrow }}
    </Motion>

    <Motion
      as="h1"
      :initial="{ opacity: 0, y: 24 }"
      :animate="{ opacity: 1, y: 0 }"
      :transition="{ type: 'spring', stiffness: 260, damping: 24, delay: 0.08 }"
      class="mt-4 text-5xl md:text-7xl font-semibold tracking-tight text-[var(--text-primary)]"
    >
      {{ title }}
    </Motion>

    <Motion
      as="p"
      :initial="{ opacity: 0, y: 20 }"
      :animate="{ opacity: 1, y: 0 }"
      :transition="{ type: 'spring', stiffness: 260, damping: 24, delay: 0.16 }"
      class="mt-6 max-w-2xl text-lg text-[var(--text-muted)]"
    >
      {{ subtitle }}
    </Motion>

    <div class="mt-12 grid grid-cols-1 md:grid-cols-3 gap-6">
      <Motion
        v-for="(item, idx) in metrics"
        :key="item.id"
        as="article"
        :initial="{ opacity: 0, y: 24, scale: 0.97 }"
        :animate="{ opacity: 1, y: 0, scale: 1 }"
        :while-hover="{ y: -5, scale: 1.015 }"
        :while-tap="{ scale: 0.985 }"
        :transition="{ type: 'spring', stiffness: 320, damping: 25, delay: 0.2 + idx * 0.07 }"
        class="glass-surface rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] p-6 cursor-pointer"
        @click="activeId = activeId === item.id ? null : item.id"
      >
        <div class="flex items-center justify-between text-xs uppercase tracking-wider text-[var(--text-muted)]">
          <span>{{ item.label }}</span>
          <span class="font-mono text-[var(--accent-primary)]">{{ item.delta }}</span>
        </div>
        <div class="mt-3 text-3xl font-semibold font-mono text-[var(--text-primary)]">
          {{ item.value }}
        </div>
        <AnimatePresence>
          <Motion
            v-if="activeId === item.id"
            as="div"
            :initial="{ opacity: 0, height: 0 }"
            :animate="{ opacity: 1, height: 'auto' }"
            :exit="{ opacity: 0, height: 0 }"
            class="mt-3 pt-3 border-t border-[var(--glass-border)] bg-[color-mix(in_oklch,var(--bg)_90%,var(--g1)_10%)] rounded-xl p-2 text-xs text-[var(--text-muted)]"
          >
            Live telemetry synchronized.
          </Motion>
        </AnimatePresence>
      </Motion>
    </div>
  </section>
</template>
```

---

## 3. Imperative Scroll & InView Choreography with `motion` JS API

```ts
// composables/useMotionReveal.ts
import { onMounted, onBeforeUnmount, type Ref } from 'vue';
import { animate, inView, stagger, spring } from 'motion';

export function useMotionReveal(containerRef: Ref<HTMLElement | null>, selector = '[data-motion-item]') {
  let stopInView: (() => void) | null = null;

  onMounted(() => {
    if (!containerRef.value || typeof window === 'undefined') return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    stopInView = inView(
      containerRef.value,
      (element) => {
        const items = element.querySelectorAll<HTMLElement>(selector);
        if (!items.length) return;
        const controls = animate(
          items,
          { opacity: [0, 1], transform: ['translateY(24px)', 'translateY(0px)'] },
          { type: spring, stiffness: 280, damping: 24, delay: stagger(0.08) }
        );
        return () => controls.stop();
      },
      { amount: 0.2 }
    );
  });

  onBeforeUnmount(() => {
    if (stopInView) stopInView();
  });
}
```

---

## 4. Interactive 3D Stage in Nuxt 4 (`@tresjs/core` / `three` + Custom Shaders & Particles)

```vue
<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import * as THREE from 'three';

const canvasRef = ref<HTMLCanvasElement | null>(null);
let cleanupFn: (() => void) | null = null;

onMounted(() => {
  const canvas = canvasRef.value;
  if (!canvas || typeof window === 'undefined') return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const readCssColor = (token: string): THREE.Color => {
    const probe = document.createElement('span');
    probe.style.color = `var(${token})`;
    document.body.appendChild(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    const ctx = document.createElement('canvas').getContext('2d');
    if (ctx) {
      ctx.fillStyle = resolved;
      return new THREE.Color(ctx.fillStyle);
    }
    return new THREE.Color().setStyle(resolved);
  };

  const g1Col = readCssColor('--g1');
  const g3Col = readCssColor('--g3');
  const textCol = readCssColor('--text');

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(canvas.clientWidth || 640, canvas.clientHeight || 400, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, (canvas.clientWidth || 640) / (canvas.clientHeight || 400), 0.1, 100);
  camera.position.set(0, 0.3, 4.2);

  const ambient = new THREE.AmbientLight(g3Col, 0.7);
  const keyLight = new THREE.DirectionalLight(textCol, 1.8);
  keyLight.position.set(3, 4, 5);
  scene.add(ambient, keyLight);

  const torusGeo = new THREE.TorusKnotGeometry(0.85, 0.26, 128, 32);
  const shaderMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uPointer: { value: new THREE.Vector2(0, 0) }, uColorA: { value: g3Col }, uColorB: { value: g1Col } },
    vertexShader: `
      uniform float uTime;
      varying vec3 vNormal;
      void main() {
        vNormal = normalMatrix * normal;
        vec3 p = position + normal * sin(uTime * 2.0 + position.x * 3.0) * 0.05;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColorA;
      uniform vec3 uColorB;
      varying vec3 vNormal;
      void main() {
        float rim = pow(1.0 - abs(dot(normalize(vNormal), vec3(0.0, 0.0, 1.0))), 2.0);
        gl_FragColor = vec4(mix(uColorA, uColorB, rim), 0.94);
      }
    `,
    transparent: true
  });
  const mesh = new THREE.Mesh(torusGeo, shaderMat);
  scene.add(mesh);

  const pts = new Float32Array(240 * 3);
  for (let i = 0; i < pts.length; i++) pts[i] = (Math.random() - 0.5) * 7;
  const ptGeo = new THREE.BufferGeometry();
  ptGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
  const ptMat = new THREE.PointsMaterial({ color: g3Col, size: 0.035 });
  const cloud = new THREE.Points(ptGeo, ptMat);
  scene.add(cloud);

  const timer = new THREE.Timer();
  let raf = 0;
  const tick = () => {
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.05);
    shaderMat.uniforms.uTime.value = timer.getElapsed();
    if (!reduced) {
      mesh.rotation.y += 0.42 * dt;
      mesh.rotation.x += 0.22 * dt;
      cloud.rotation.y -= 0.1 * dt;
    }
    renderer.render(scene, camera);
    if (!reduced) raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  cleanupFn = () => {
    cancelAnimationFrame(raf);
    timer.dispose();
    torusGeo.dispose();
    shaderMat.dispose();
    ptGeo.dispose();
    ptMat.dispose();
    renderer.dispose();
  };
});

onBeforeUnmount(() => {
  if (cleanupFn) cleanupFn();
});
</script>

<template>
  <ClientOnly>
    <div class="relative w-full h-[400px] overflow-hidden touch-none" style="touch-action: none;">
      <canvas ref="canvasRef" data-3d-stage="true" class="w-full h-full block" />
    </div>
  </ClientOnly>
</template>
```

---

## 5. Modern Scroll Interaction Effects (`useScrollInteraction` Composable + `prefers-reduced-motion`)

```ts
// app/composables/useScrollInteraction.ts
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { animate, inView, scroll, stagger, spring } from 'motion';

export function useScrollInteraction(
  progressTarget: () => HTMLElement | null,
  sectionTarget: () => HTMLElement | null,
  bannerTarget?: () => HTMLElement | null
) {
  const isStickyGlass = ref(false);
  let cleanups: Array<() => void> = [];

  const updateHeader = () => {
    isStickyGlass.value = window.scrollY > 20;
  };

  onMounted(() => {
    if (typeof window === 'undefined') return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    updateHeader();
    window.addEventListener('scroll', updateHeader, { passive: true });
    cleanups.push(() => window.removeEventListener('scroll', updateHeader));

    const bar = progressTarget();
    if (bar) {
      bar.style.backgroundImage = 'var(--grad-mesh)';
      const stopScroll = scroll(animate(bar, { transform: ['scaleX(0)', 'scaleX(1)'] }));
      cleanups.push(() => stopScroll());
    }

    const banner = bannerTarget?.();
    if (banner && !reduced) {
      const stopBanner = scroll(animate(banner, { transform: ['translateY(0px)', 'translateY(-24px)'] }));
      cleanups.push(() => stopBanner());
    }

    const section = sectionTarget();
    if (section && !reduced) {
      const stopView = inView(section, () => {
        const nodes = section.querySelectorAll<HTMLElement>('[data-reveal]');
        if (!nodes.length) return;
        const ctrl = animate(
          nodes,
          { opacity: [0, 1], transform: ['translateY(20px)', 'translateY(0px)'] },
          { type: spring, stiffness: 280, damping: 24, delay: stagger(0.06) }
        );
        return () => ctrl.stop();
      });
      cleanups.push(() => stopView());
    }
  });

  onBeforeUnmount(() => {
    for (const stop of cleanups) stop();
    cleanups = [];
  });

  return { isStickyGlass };
}
```

## 6. Interactive Hero Banner Carousel Transitions (`AnimatePresence` + Keyboard/Swipe/Pause)

```vue
<script setup lang="ts">
import { Motion, AnimatePresence } from 'motion-v';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

export interface CarouselSlide {
  id: string;
  headline: string;
  summary: string;
  image: string;
  imageAlt?: string;
}

const props = defineProps<{ slides: CarouselSlide[] }>();
const index = ref(0);
const paused = ref(false);
const reducedMotion = ref(false);
const touchX = ref<number | null>(null);
let timer: ReturnType<typeof setInterval> | null = null;

const activeSlide = computed(() => props.slides[index.value] ?? null);

function step(delta: number): void {
  if (!props.slides.length) return;
  index.value = ((index.value + delta) % props.slides.length + props.slides.length) % props.slides.length;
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

onMounted(() => {
  reducedMotion.value = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (props.slides.length <= 1 || reducedMotion.value) return;
  timer = setInterval(() => {
    if (!paused.value) step(1);
  }, 3400);
});

onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <section
    aria-roledescription="carousel"
    aria-label="Featured showcase highlights"
    tabindex="0"
    style="perspective: 1200px; background-image: var(--grad-ambient);"
    class="relative w-full min-h-[75dvh] overflow-hidden"
    @keydown="onKeydown"
    @mouseenter="paused = true"
    @mouseleave="paused = false"
    @focusin="paused = true"
    @focusout="paused = false"
    @touchstart.passive="touchX = $event.touches[0]?.clientX ?? null"
    @touchend="(e) => {
      if (touchX === null) return;
      const dx = (e.changedTouches[0]?.clientX ?? touchX) - touchX;
      if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
      touchX = null;
    }"
  >
    <AnimatePresence mode="wait">
      <Motion
        v-if="activeSlide"
        :key="activeSlide.id"
        as="div"
        class="glass-surface w-full rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] p-6"
        :initial="reducedMotion ? { opacity: 1 } : { opacity: 0, x: 24 }"
        :animate="{ opacity: 1, x: 0 }"
        :exit="reducedMotion ? { opacity: 1 } : { opacity: 0, x: -24 }"
        :transition="{ type: 'spring', stiffness: 300, damping: 28 }"
      >
        <img :src="activeSlide.image" :alt="activeSlide.imageAlt || activeSlide.headline" class="absolute inset-0 -z-10 w-full h-full object-cover" />
        <h2>{{ activeSlide.headline }}</h2>
        <p>{{ activeSlide.summary }}</p>
      </Motion>
    </AnimatePresence>
    <div role="tablist" aria-label="Slide selector" class="glass-surface flex gap-2 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] px-3 py-2">
      <button v-for="(s, idx) in slides" :key="s.id" type="button" role="tab" :aria-selected="idx === index" :aria-label="`Slide ${idx + 1}`" :style="idx === index ? { backgroundImage: 'var(--grad-mesh)' } : undefined" @click="index = idx" />
    </div>
    <button type="button" aria-label="Previous slide" class="glass-surface min-h-[44px] px-3 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)]" @click="step(-1)">Prev</button>
    <button type="button" aria-label="Next slide" class="glass-surface min-h-[44px] px-3 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)]" @click="step(1)">Next</button>
  </section>
</template>
```

## 7. Motion Menu, Dock & 4-Stop Analogous OKLCH Glass Tokens

```vue
<template>
  <nav data-bottom-dock aria-label="Mobile navigation" class="glass-surface fixed bottom-4 inset-x-4 z-50 md:hidden flex justify-around rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] p-1.5">
    <Motion v-for="item in items" :key="item.href" as="div" :while-hover="{ scale: 1.05 }" :while-tap="{ scale: 0.94 }" :transition="{ type: 'spring', stiffness: 360, damping: 24 }">
      <NuxtLink :to="item.href" class="relative min-h-[44px] px-3 inline-flex items-center rounded-xl text-xs font-medium">
        <Motion v-if="route.path === item.href" layout-id="dock-pill" as="span" style="background-image: var(--grad-mesh)" class="absolute inset-0 -z-10 rounded-xl opacity-30" />
        {{ item.label }}
      </NuxtLink>
    </Motion>
  </nav>
</template>

<style>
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

  /* Canonical aliases */
  --bg-canvas: var(--bg);
  --text-primary: var(--text);
  --bg-glass: var(--glass-bg);
  --border-hairline: var(--glass-border);
  --glass-specular: var(--glass-highlight);
  --grad-1: var(--g1); --grad-2: var(--g2); --grad-3: var(--g3); --grad-4: var(--g4);
  --grad-mesh: linear-gradient(135deg, var(--grad-1), var(--grad-2), var(--grad-3), var(--grad-4));
  --grad-ambient: radial-gradient(circle at 14% 20%, color-mix(in oklch, var(--grad-1) 20%, transparent), transparent 50%);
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
@supports not (backdrop-filter: blur(1px)) {
  .glass-surface { background: color-mix(in oklch, var(--bg) 92%, var(--g1)); }
}
</style>
```

