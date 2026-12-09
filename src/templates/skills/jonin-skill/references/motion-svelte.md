---
name: motion-svelte
description: Verified Motion implementation reference for SvelteKit 2 and Svelte 5 (Runes) — combining svelte/motion class primitives (Spring, Tween) with the official motion JS API (animate, inView, scroll, stagger, spring) for interactive canvases, docks, and metric cards.
tags:
  - motion
  - sveltekit
  - svelte-5
  - runes
  - spring
  - animation
---

# Motion for SvelteKit 2 & Svelte 5 (`svelte/motion` + `motion` JS API)

Use this reference for all **SvelteKit 2 + Svelte 5 (Runes)** builds, including Konoha's own Web UI. Svelte 5.8+ provides reactive class-based physics primitives (`Spring` and `Tween` from `'svelte/motion'`) that pair directly with `$state`/`$derived` Runes and the official `'motion'` WAAPI engine (`animate`, `inView`, `scroll`, `stagger`, `spring`). Every animation and visual effect MUST be JS-driven (never CSS-only; CSS is supporting only), and Three.js (`three`, `@threlte/core`) + WebGL + Canvas are FIRST-CLASS supported (`onMount`/`onDestroy` cleanup, `THREE.Timer` + `THREE.PCFShadowMap`, banning `THREE.Clock`/`PCFSoftShadowMap`, reading palette colors via `getComputedStyle(...)`).

## 1. Installation & Imports

```bash
rtk pnpm add motion three @types/three @threlte/core @threlte/extras --silent
```

```ts
import { Spring, Tween } from 'svelte/motion';
import { cubicOut } from 'svelte/easing';
import { animate, inView, scroll, stagger, spring } from 'motion';
```

---

## 2. Reusable Svelte 5 Motion Action (`use:motionReveal` & `use:motionCard`)

```ts
// src/lib/motion.ts
import { animate, inView, stagger, spring } from 'motion';

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function motionReveal(
  node: HTMLElement,
  options: { delay?: number; y?: number; staggerSelector?: string } = {}
) {
  if (prefersReducedMotion()) {
    node.style.opacity = '1';
    return {};
  }

  const yOffset = options.y ?? 20;
  const delay = options.delay ?? 0;

  const stop = inView(
    node,
    () => {
      if (options.staggerSelector) {
        const children = node.querySelectorAll<HTMLElement>(options.staggerSelector);
        if (children.length > 0) {
          const ctrl = animate(
            children,
            { opacity: [0, 1], transform: [`translateY(${yOffset}px)`, 'translateY(0px)'] },
            { type: spring, stiffness: 280, damping: 24, delay: stagger(0.06, { startDelay: delay }) }
          );
          return () => ctrl.stop();
        }
      }
      const ctrl = animate(
        node,
        { opacity: [0, 1], transform: [`translateY(${yOffset}px) scale(0.985)`, 'translateY(0px) scale(1)'] },
        { type: spring, stiffness: 280, damping: 24, delay }
      );
      return () => ctrl.stop();
    },
    { amount: 0.15 }
  );

  return {
    destroy() {
      stop();
    }
  };
}
```

---

## 3. Svelte 5 `Spring` Interactive Metric Card & Spider Flip Physics

```svelte
<script lang="ts">
  import { Spring } from 'svelte/motion';

  let { label, value, delta = '' } = $props<{ label: string; value: string; delta?: string }>();

  const tilt = new Spring({ x: 0, y: 0, scale: 1 }, { stiffness: 0.18, damping: 0.72 });

  function onPointerMove(e: PointerEvent) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    tilt.target = { x: -ny * 8, y: nx * 8, scale: 1.015 };
  }

  function onPointerLeave() {
    tilt.target = { x: 0, y: 0, scale: 1 };
  }
</script>

<article
  onpointermove={onPointerMove}
  onpointerleave={onPointerLeave}
  style="transform: perspective(1200px) rotateX({tilt.current.x}deg) rotateY({tilt.current.y}deg) scale({tilt.current.scale}); background-image: var(--grad-ambient);"
  class="glass-surface rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] p-6"
>
  <div class="flex items-center justify-between text-xs uppercase tracking-wider text-[var(--text-muted)]">
    <span>{label}</span>
    {#if delta}
      <span class="font-mono text-[var(--accent-primary)]">{delta}</span>
    {/if}
  </div>
  <div class="mt-3 text-3xl font-semibold font-mono text-[var(--text-primary)]">{value}</div>
</article>
```

---

## 4. Bottom Dock Gaussian Spring Magnification in Svelte 5

```svelte
<script lang="ts">
  import { Spring } from 'svelte/motion';

  interface DockItem {
    id: string;
    label: string;
    path: string;
  }

  let { items = [], activePath = '' } = $props<{ items: DockItem[]; activePath: string }>();
  let pointerX = $state<number | null>(null);
  let itemRefs: (HTMLElement | null)[] = [];

  const hoverScale = new Spring(1, { stiffness: 0.22, damping: 0.68 });

  function computeScale(idx: number): number {
    if (pointerX === null || !itemRefs[idx]) return 1;
    const rect = itemRefs[idx]!.getBoundingClientRect();
    const center = rect.left + rect.width / 2;
    const dist = Math.abs(pointerX - center);
    return 1 + 0.22 * Math.exp(-(dist * dist) / (2 * 64 * 64));
  }
</script>

<nav
  data-bottom-dock
  aria-label="Operational dock"
  onpointermove={(e) => { pointerX = e.clientX; hoverScale.target = 1.02; }}
  onpointerleave={() => { pointerX = null; hoverScale.target = 1; }}
  class="glass-surface fixed bottom-5 left-1/2 -translate-x-1/2 z-50 md:hidden flex items-center gap-1.5 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] px-3 py-2"
>
  {#each items as item, idx (item.id)}
    {@const scale = computeScale(idx)}
    <a
      bind:this={itemRefs[idx]}
      href={item.path}
      style="min-height: 44px; transform: translateY({(1 - scale) * 14}px) scale({scale}); {activePath === item.path ? 'background-image: var(--grad-mesh);' : ''}"
      class="relative inline-flex items-center px-3.5 py-2 rounded-xl text-xs font-medium text-[var(--text-primary)] {activePath === item.path ? 'border border-[var(--border-hairline)]' : ''}"
    >
      {item.label}
    </a>
  {/each}
</nav>
```

---

## 5. Interactive 3D Stage in Svelte 5 (`@threlte/core` / `three` + `Spring` Camera & Shaders)

```svelte
<script lang="ts">
  import { onMount } from 'svelte';
  import { Spring } from 'svelte/motion';
  import * as THREE from 'three';

  let canvasEl: HTMLCanvasElement | null = null;
  const pointer = new Spring({ x: 0, y: 0 }, { stiffness: 0.14, damping: 0.76 });

  onMount(() => {
    if (!canvasEl) return;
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

    const renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(canvasEl.clientWidth || 640, canvasEl.clientHeight || 400, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, (canvasEl.clientWidth || 640) / (canvasEl.clientHeight || 400), 0.1, 100);
    camera.position.set(0, 0.3, 4.2);

    scene.add(new THREE.AmbientLight(g3Col, 0.7));
    const dirLight = new THREE.DirectionalLight(textCol, 1.8);
    dirLight.position.set(3, 4, 5);
    scene.add(dirLight);

    const geo = new THREE.OctahedronGeometry(1.05, 3);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uColorA: { value: g3Col }, uColorB: { value: g1Col } },
      vertexShader: `
        uniform float uTime;
        varying vec3 vN;
        void main() {
          vN = normalMatrix * normal;
          vec3 p = position + normal * sin(uTime * 2.2 + position.y * 3.0) * 0.06;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uColorA;
        uniform vec3 uColorB;
        varying vec3 vN;
        void main() {
          float rim = pow(1.0 - abs(dot(normalize(vN), vec3(0.0, 0.0, 1.0))), 2.1);
          gl_FragColor = vec4(mix(uColorA, uColorB, rim), 0.93);
        }
      `,
      transparent: true
    });
    const core = new THREE.Mesh(geo, mat);
    scene.add(core);

    const pts = new Float32Array(240 * 3);
    for (let i = 0; i < pts.length; i++) pts[i] = (Math.random() - 0.5) * 7;
    const ptGeo = new THREE.BufferGeometry();
    ptGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    const ptMat = new THREE.PointsMaterial({ color: g3Col, size: 0.035 });
    scene.add(new THREE.Points(ptGeo, ptMat));

    const timer = new THREE.Timer();
    let raf = 0;
    const loop = () => {
      timer.update();
      const dt = Math.min(timer.getDelta(), 0.05);
      mat.uniforms.uTime.value = timer.getElapsed();
      if (!reduced) {
        core.rotation.y += (0.35 + pointer.current.x * 0.6) * dt;
        core.rotation.x += (0.2 + pointer.current.y * 0.6) * dt;
        camera.position.x = pointer.current.x * 0.45;
        camera.position.y = pointer.current.y * 0.35;
        camera.lookAt(0, 0, 0);
      }
      renderer.render(scene, camera);
      if (!reduced) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      timer.dispose();
      geo.dispose();
      mat.dispose();
      ptGeo.dispose();
      ptMat.dispose();
      renderer.dispose();
    };
  });
</script>

<div
  role="region"
  aria-label="Interactive 3D telemetry stage"
  onpointermove={(e) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    pointer.target = { x: ((e.clientX - r.left) / r.width - 0.5) * 2, y: -(((e.clientY - r.top) / r.height - 0.5) * 2) };
  }}
  onpointerleave={() => { pointer.target = { x: 0, y: 0 }; }}
  class="relative w-full h-[400px] overflow-hidden touch-none"
  style="touch-action: none;"
>
  <canvas bind:this={canvasEl} data-3d-stage="true" class="w-full h-full block"></canvas>
</div>
```

---

## 6. Modern Scroll Interaction Effects (`scroll()` Progress, Sticky Glass & `prefers-reduced-motion`)

```ts
// src/lib/scrollChoreography.ts
import { inView, scroll, animate, stagger, spring } from 'motion';

export function mountScrollEffects(progressEl: HTMLElement | null, gridEl: HTMLElement | null, bannerEl?: HTMLElement | null): () => void {
  if (typeof window === 'undefined') return () => {};
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const cleanups: Array<() => void> = [];

  if (progressEl) {
    progressEl.style.backgroundImage = 'var(--grad-mesh)';
    const stopProgress = scroll(animate(progressEl, { transform: ['scaleX(0)', 'scaleX(1)'] }));
    cleanups.push(() => stopProgress());
  }

  if (bannerEl && !reduced) {
    const stopBanner = scroll(animate(bannerEl, { transform: ['translateY(0px)', 'translateY(-24px)'] }));
    cleanups.push(() => stopBanner());
  }

  if (gridEl && !reduced) {
    const stopReveal = inView(
      gridEl,
      () => {
        const items = gridEl.querySelectorAll<HTMLElement>('[data-scroll-item]');
        if (!items.length) return;
        const ctrl = animate(
          items,
          { opacity: [0, 1], transform: ['translateY(20px)', 'translateY(0px)'] },
          { type: spring, stiffness: 280, damping: 24, delay: stagger(0.06) }
        );
        return () => ctrl.stop();
      },
      { amount: 0.15 }
    );
    cleanups.push(() => stopReveal());
  }

  return () => {
    for (const stop of cleanups) stop();
  };
}
```

## 7. Interactive Hero Banner Carousel Transitions in Svelte 5 (`Tween` + Swipe + Keyboard + Hover/Focus Pause)

```svelte
<script lang="ts">
  import { Tween } from 'svelte/motion';
  import { cubicOut } from 'svelte/easing';
  import { onDestroy, onMount } from 'svelte';

  export interface SlideItem {
    id: string;
    headline: string;
    summary: string;
    image: string;
    imageAlt?: string;
  }

  let { slides = [] as SlideItem[] } = $props<{ slides?: SlideItem[] }>();
  let activeIndex = $state(0);
  let paused = $state(false);
  let touchX = $state<number | null>(null);
  let timer: ReturnType<typeof setInterval> | null = null;

  const slideOffset = new Tween(0, { duration: 320, easing: cubicOut });

  function selectSlide(next: number): void {
    if (!slides.length) return;
    const bounded = ((next % slides.length) + slides.length) % slides.length;
    activeIndex = bounded;
    const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    slideOffset.set(0, { duration: 0 });
    if (!reduced) void slideOffset.set(1, { duration: 320 });
  }

  onMount(() => {
    if (slides.length <= 1 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    timer = setInterval(() => {
      if (!paused) selectSlide(activeIndex + 1);
    }, 3400);
  });

  onDestroy(() => {
    if (timer) clearInterval(timer);
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
  aria-roledescription="carousel"
  aria-label="Featured showcase highlights"
  tabindex="0"
  style="position: relative; width: 100%; min-height: 75dvh; overflow: hidden; perspective: 1200px; background-image: var(--grad-ambient);"
  onkeydown={(e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); selectSlide(activeIndex + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); selectSlide(activeIndex - 1); }
  }}
  onmouseenter={() => { paused = true; }}
  onmouseleave={() => { paused = false; }}
  onfocusin={() => { paused = true; }}
  onfocusout={() => { paused = false; }}
  ontouchstart={(e) => { touchX = e.touches[0]?.clientX ?? null; }}
  ontouchend={(e) => {
    if (touchX === null) return;
    const dx = (e.changedTouches[0]?.clientX ?? touchX) - touchX;
    if (Math.abs(dx) > 40) selectSlide(activeIndex + (dx < 0 ? 1 : -1));
    touchX = null;
  }}
>
  {#if slides[activeIndex]}
    <img src={slides[activeIndex].image} alt={slides[activeIndex].imageAlt || slides[activeIndex].headline} style="position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 0;" />
    <div class="glass-surface" style="position: relative; z-index: 1; opacity: {0.75 + 0.25 * slideOffset.current}; transform: translateY({(1 - slideOffset.current) * 8}px); background: var(--glass-bg); backdrop-filter: blur(var(--glass-blur)) saturate(180%); border: 1px solid var(--glass-border); box-shadow: var(--glass-highlight); border-radius: 1rem; padding: 1.5rem;">
      <h2>{slides[activeIndex].headline}</h2>
      <p>{slides[activeIndex].summary}</p>
    </div>
  {/if}
  <div role="tablist" aria-label="Slide pagination" class="glass-surface" style="display: flex; gap: 0.5rem; background: var(--glass-bg); backdrop-filter: blur(var(--glass-blur)) saturate(180%); border: 1px solid var(--glass-border); box-shadow: var(--glass-highlight); padding: 0.45rem 0.75rem; border-radius: 999px;">
    {#each slides as s, idx (s.id)}
      <button type="button" role="tab" aria-selected={idx === activeIndex} aria-label="Slide {idx + 1}" onclick={() => selectSlide(idx)} style={idx === activeIndex ? 'background: var(--grad-mesh);' : ''}></button>
    {/each}
  </div>
  <button type="button" aria-label="Previous slide" class="glass-surface" onclick={() => selectSlide(activeIndex - 1)} style="min-height: 44px; background: var(--glass-bg); backdrop-filter: blur(var(--glass-blur)) saturate(180%); border: 1px solid var(--glass-border); box-shadow: var(--glass-highlight);">Prev</button>
  <button type="button" aria-label="Next slide" class="glass-surface" onclick={() => selectSlide(activeIndex + 1)} style="min-height: 44px; background: var(--glass-bg); backdrop-filter: blur(var(--glass-blur)) saturate(180%); border: 1px solid var(--glass-border); box-shadow: var(--glass-highlight);">Next</button>
</section>
```

```css
/* Core single-layer glass + 4-stop analogous OKLCH contract (no glass on glass, no colored glow, no screen blend washout) */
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
```

