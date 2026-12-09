---
name: motion-angular
description: Verified Motion implementation reference for Angular 19/20+ Standalone Components & Signals — using the official motion JS API (animate, inView, scroll, stagger, spring) with afterNextRender, ElementRef, and DestroyRef cleanup.
tags:
  - motion
  - angular
  - signals
  - standalone-components
  - animation
---

# Motion for Angular 19/20+ (`motion` JS API + Signals & `afterNextRender`)

Use this reference for all **Angular 19/20+** builds. Angular standalone components integrate directly with the official `'motion'` package (`animate`, `inView`, `scroll`, `stagger`, `spring`) using `afterNextRender()`, `ElementRef`, Angular `signal()`/`effect()`, and `DestroyRef` for SSR-safe hydration and deterministic teardown. Every animation and visual effect MUST be JS-driven (never CSS-only; CSS is supporting only), and Three.js (`three`, `angular-three`) + WebGL + Canvas are FIRST-CLASS supported (`afterNextRender()` + `NgZone.runOutsideAngular()` + `DestroyRef.onDestroy()`, `THREE.Timer` + `THREE.PCFShadowMap`, banning `THREE.Clock`/`PCFSoftShadowMap`, reading palette colors via `getComputedStyle(...)`).

## 1. Installation & Imports

```bash
rtk pnpm add motion gsap three @types/three angular-three --silent
```

```ts
import {
  Component,
  ElementRef,
  DestroyRef,
  inject,
  signal,
  viewChild,
  viewChildren,
  afterNextRender
} from '@angular/core';
import { animate, inView, scroll, stagger, spring } from 'motion';
```

---

## 2. Staggered Narrative Hero & Metric Cards in Angular 19/20+

```ts
import {
  Component,
  ElementRef,
  DestroyRef,
  inject,
  input,
  signal,
  viewChild,
  afterNextRender
} from '@angular/core';
import { animate, inView, stagger, spring } from 'motion';

export interface MetricItem {
  id: string;
  label: string;
  value: string;
  delta: string;
}

@Component({
  selector: 'app-hero-stage',
  standalone: true,
  template: `
    <section #stageRef class="relative min-h-[100dvh] flex flex-col justify-center py-24 px-6">
      <span data-motion-hero class="inline-flex items-center gap-2 text-xs uppercase tracking-widest text-[var(--accent-primary)]">
        {{ eyebrow() }}
      </span>
      <h1 data-motion-hero class="mt-4 text-5xl md:text-7xl font-semibold tracking-tight text-[var(--text-primary)]">
        {{ title() }}
      </h1>
      <p data-motion-hero class="mt-6 max-w-2xl text-lg text-[var(--text-muted)]">
        {{ subtitle() }}
      </p>

      <div class="mt-12 grid grid-cols-1 md:grid-cols-3 gap-6">
        @for (item of metrics(); track item.id) {
          <article
            data-motion-card
            (pointerenter)="onCardHover($event, true)"
            (pointerleave)="onCardHover($event, false)"
            (click)="selectedId.set(item.id)"
            class="glass-surface rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] p-6 cursor-pointer"
          >
            <div class="flex items-center justify-between text-xs uppercase tracking-wider text-[var(--text-muted)]">
              <span>{{ item.label }}</span>
              <span class="font-mono text-[var(--accent-primary)]">{{ item.delta }}</span>
            </div>
            <div class="mt-3 text-3xl font-semibold font-mono text-[var(--text-primary)]">
              {{ item.value }}
            </div>
          </article>
        }
      </div>
    </section>
  `
})
export class HeroStageComponent {
  readonly eyebrow = input.required<string>();
  readonly title = input.required<string>();
  readonly subtitle = input.required<string>();
  readonly metrics = input<MetricItem[]>([]);
  readonly selectedId = signal<string | null>(null);

  private readonly stageRef = viewChild<ElementRef<HTMLElement>>('stageRef');
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    afterNextRender(() => {
      const host = this.stageRef()?.nativeElement;
      if (!host || typeof window === 'undefined') return;
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

      const heroItems = host.querySelectorAll<HTMLElement>('[data-motion-hero]');
      const heroCtrl = animate(
        heroItems,
        { opacity: [0, 1], transform: ['translateY(22px)', 'translateY(0px)'] },
        { type: spring, stiffness: 280, damping: 24, delay: stagger(0.08) }
      );

      const stopInView = inView(
        host,
        () => {
          const cards = host.querySelectorAll<HTMLElement>('[data-motion-card]');
          if (!cards.length) return;
          const cardCtrl = animate(
            cards,
            { opacity: [0, 1], transform: ['translateY(24px) scale(0.98)', 'translateY(0px) scale(1)'] },
            { type: spring, stiffness: 300, damping: 25, delay: stagger(0.07, { startDelay: 0.18 }) }
          );
          return () => cardCtrl.stop();
        },
        { amount: 0.15 }
      );

      this.destroyRef.onDestroy(() => {
        heroCtrl.stop();
        stopInView();
      });
    });
  }

  onCardHover(event: PointerEvent, entering: boolean): void {
    const el = event.currentTarget as HTMLElement | null;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    animate(
      el,
      { transform: entering ? 'translateY(-4px) scale(1.015)' : 'translateY(0px) scale(1)' },
      { type: spring, stiffness: 380, damping: 24 }
    );
  }
}
```

---

## 3. Native `animate.enter` / `animate.leave` & Interactive 3D Stage (`three` + `NgZone.runOutsideAngular`)

```ts
import {
  Component,
  ElementRef,
  DestroyRef,
  NgZone,
  inject,
  signal,
  viewChild,
  afterNextRender
} from '@angular/core';
import * as THREE from 'three';

@Component({
  selector: 'app-orbital-3d-stage',
  standalone: true,
  template: `
    <div
      animate.enter="stage-enter"
      animate.leave="stage-leave"
      (pointermove)="onPointerMove($event)"
      (pointerleave)="pointer.set({ x: 0, y: 0 })"
      class="relative w-full h-[400px] overflow-hidden touch-none"
      style="touch-action: none;"
    >
      <canvas #canvasRef data-3d-stage="true" class="w-full h-full block"></canvas>
    </div>
  `
})
export class Orbital3dStageComponent {
  readonly pointer = signal({ x: 0, y: 0 });
  private readonly canvasRef = viewChild<ElementRef<HTMLCanvasElement>>('canvasRef');
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);

  constructor() {
    afterNextRender(() => {
      const canvas = this.canvasRef()?.nativeElement;
      if (!canvas || typeof window === 'undefined') return;
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      this.zone.runOutsideAngular(() => {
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

        scene.add(new THREE.AmbientLight(g3Col, 0.7));
        const keyLight = new THREE.DirectionalLight(textCol, 1.8);
        keyLight.position.set(3, 4, 5);
        scene.add(keyLight);

        const geo = new THREE.IcosahedronGeometry(1.0, 3);
        const mat = new THREE.ShaderMaterial({
          uniforms: { uTime: { value: 0 }, uColorA: { value: g3Col }, uColorB: { value: g1Col } },
          vertexShader: `
            uniform float uTime;
            varying vec3 vN;
            void main() {
              vN = normalMatrix * normal;
              vec3 p = position + normal * sin(uTime * 2.0 + position.z * 3.0) * 0.06;
              gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
            }
          `,
          fragmentShader: `
            uniform vec3 uColorA;
            uniform vec3 uColorB;
            varying vec3 vN;
            void main() {
              float rim = pow(1.0 - abs(dot(normalize(vN), vec3(0.0, 0.0, 1.0))), 2.0);
              gl_FragColor = vec4(mix(uColorA, uColorB, rim), 0.92);
            }
          `,
          transparent: true
        });
        const mesh = new THREE.Mesh(geo, mat);
        scene.add(mesh);

        const pts = new Float32Array(240 * 3);
        for (let i = 0; i < pts.length; i++) pts[i] = (Math.random() - 0.5) * 7;
        const ptGeo = new THREE.BufferGeometry();
        ptGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
        const ptMat = new THREE.PointsMaterial({ color: g3Col, size: 0.035 });
        scene.add(new THREE.Points(ptGeo, ptMat));

        const timer = new THREE.Timer();
        let raf = 0;
        const tick = () => {
          timer.update();
          const dt = Math.min(timer.getDelta(), 0.05);
          mat.uniforms.uTime.value = timer.getElapsed();
          if (!reduced) {
            const p = this.pointer();
            mesh.rotation.y += (0.35 + p.x * 0.6) * dt;
            mesh.rotation.x += (0.2 + p.y * 0.6) * dt;
            camera.position.x = p.x * 0.45;
            camera.position.y = p.y * 0.35;
            camera.lookAt(0, 0, 0);
          }
          renderer.render(scene, camera);
          if (!reduced) raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);

        this.destroyRef.onDestroy(() => {
          cancelAnimationFrame(raf);
          timer.dispose();
          geo.dispose();
          mat.dispose();
          ptGeo.dispose();
          ptMat.dispose();
          renderer.dispose();
        });
      });
    });
  }

  onPointerMove(event: PointerEvent): void {
    const el = event.currentTarget as HTMLElement | null;
    if (!el) return;
    const r = el.getBoundingClientRect();
    this.pointer.set({
      x: ((event.clientX - r.left) / (r.width || 1) - 0.5) * 2,
      y: -(((event.clientY - r.top) / (r.height || 1) - 0.5) * 2)
    });
  }
}
```

---

## 4. Modern Scroll Interaction Effects (`scroll()` Progress & `inView` Reveals via Signals)

```ts
import { Component, DestroyRef, ElementRef, afterNextRender, inject, signal, viewChild } from '@angular/core';
import { animate, inView, scroll, stagger, spring } from 'motion';

@Component({
  selector: 'app-scroll-story-band',
  standalone: true,
  template: `
    <div #progressBar class="scroll-progress-bar" style="background-image: var(--grad-mesh);" aria-hidden="true"></div>
    <section #bandRef class="glass-surface scroll-band" [style.background]="'var(--header-scrolled-bg)'" [style.color]="'var(--header-scrolled-fg)'" [class.sticky-active]="stickyGlass()">
      <ng-content />
    </section>
  `
})
export class ScrollStoryBandComponent {
  readonly stickyGlass = signal(false);
  private readonly progressRef = viewChild<ElementRef<HTMLElement>>('progressBar');
  private readonly bandRef = viewChild<ElementRef<HTMLElement>>('bandRef');
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    afterNextRender(() => {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const onScroll = () => this.stickyGlass.set(window.scrollY > 20);
      onScroll();
      window.addEventListener('scroll', onScroll, { passive: true });

      const stopFns: Array<() => void> = [() => window.removeEventListener('scroll', onScroll)];
      const barEl = this.progressRef()?.nativeElement;
      if (barEl) {
        const stopScroll = scroll(animate(barEl, { transform: ['scaleX(0)', 'scaleX(1)'] }));
        stopFns.push(() => stopScroll());
      }

      const bandEl = this.bandRef()?.nativeElement;
      if (bandEl && !reduced) {
        const stopView = inView(bandEl, () => {
          const cards = bandEl.querySelectorAll<HTMLElement>('[data-scroll-item]');
          if (!cards.length) return;
          const ctrl = animate(
            cards,
            { opacity: [0, 1], transform: ['translateY(22px)', 'translateY(0px)'] },
            { type: spring, stiffness: 280, damping: 24, delay: stagger(0.06) }
          );
          return () => ctrl.stop();
        });
        stopFns.push(() => stopView());
      }

      this.destroyRef.onDestroy(() => {
        for (const fn of stopFns) fn();
      });
    });
  }
}
```

## 5. Interactive Hero Banner Carousel Transitions in Angular 20+ Signals

```ts
import { Component, DestroyRef, ElementRef, afterNextRender, computed, inject, input, signal, viewChild } from '@angular/core';
import { animate, spring } from 'motion';

export interface BannerSlideItem {
  id: string;
  headline: string;
  summary: string;
  image: string;
  imageAlt?: string;
}

@Component({
  selector: 'app-motion-hero-carousel',
  standalone: true,
  template: `
    <section
      aria-roledescription="carousel"
      aria-label="Featured showcase highlights"
      tabindex="0"
      style="perspective: 1200px; background-image: var(--grad-ambient);"
      class="relative w-full min-h-[75dvh] overflow-hidden"
      (keydown)="onKey($event)"
      (mouseenter)="paused.set(true)"
      (mouseleave)="paused.set(false)"
      (focusin)="paused.set(true)"
      (focusout)="paused.set(false)"
      (touchstart)="touchStart($event)"
      (touchend)="touchEnd($event)"
    >
      <div #slideStage aria-live="polite" class="glass-surface rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] p-6">
        @if (activeSlide(); as slide) {
          <img [src]="slide.image" [alt]="slide.imageAlt || slide.headline" class="absolute inset-0 -z-10 w-full h-full object-cover" />
          <h2>{{ slide.headline }}</h2>
          <p>{{ slide.summary }}</p>
        }
      </div>
      <div role="tablist" aria-label="Slide indicators" class="glass-surface flex gap-2 rounded-full border border-[var(--glass-border)] bg-[var(--glass-bg)] backdrop-blur-[var(--glass-blur)] backdrop-saturate-[180%] shadow-[var(--glass-highlight)] px-3 py-2">
        @for (s of slides(); track s.id; let i = $index) {
          <button type="button" role="tab" [attr.aria-selected]="i === index()" [attr.aria-label]="'Slide ' + (i + 1)" [style.background-image]="i === index() ? 'var(--grad-mesh)' : null" (click)="goTo(i)"></button>
        }
      </div>
      <button type="button" aria-label="Previous slide" class="glass-surface" style="min-height: 44px; background: var(--glass-bg); backdrop-filter: blur(var(--glass-blur)) saturate(180%); border: 1px solid var(--glass-border); box-shadow: var(--glass-highlight);" (click)="step(-1)">Prev</button>
      <button type="button" aria-label="Next slide" class="glass-surface" style="min-height: 44px; background: var(--glass-bg); backdrop-filter: blur(var(--glass-blur)) saturate(180%); border: 1px solid var(--glass-border); box-shadow: var(--glass-highlight);" (click)="step(1)">Next</button>
    </section>
  `
})
export class MotionHeroCarouselComponent {
  readonly slides = input.required<BannerSlideItem[]>();
  readonly index = signal(0);
  readonly paused = signal(false);
  readonly activeSlide = computed(() => this.slides()[this.index()] ?? null);
  private readonly stageRef = viewChild<ElementRef<HTMLElement>>('slideStage');
  private readonly destroyRef = inject(DestroyRef);
  private touchX: number | null = null;

  constructor() {
    afterNextRender(() => {
      if (this.slides().length <= 1 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const timer = setInterval(() => {
        if (!this.paused()) this.step(1);
      }, 3400);
      this.destroyRef.onDestroy(() => clearInterval(timer));
    });
  }

  goTo(next: number): void {
    const len = this.slides().length;
    if (!len) return;
    this.index.set(((next % len) + len) % len);
    const el = this.stageRef()?.nativeElement;
    if (el && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      animate(el, { opacity: [0.35, 1], transform: ['translateX(16px)', 'translateX(0px)'] }, { type: spring, stiffness: 300, damping: 26 });
    }
  }

  step(delta: number): void { this.goTo(this.index() + delta); }

  onKey(ev: KeyboardEvent): void {
    if (ev.key === 'ArrowRight') { ev.preventDefault(); this.step(1); }
    else if (ev.key === 'ArrowLeft') { ev.preventDefault(); this.step(-1); }
  }

  touchStart(ev: TouchEvent): void { this.touchX = ev.touches[0]?.clientX ?? null; }

  touchEnd(ev: TouchEvent): void {
    if (this.touchX === null) return;
    const dx = (ev.changedTouches[0]?.clientX ?? this.touchX) - this.touchX;
    if (Math.abs(dx) > 40) this.step(dx < 0 ? 1 : -1);
    this.touchX = null;
  }
}
```

## 6. Motion Menu, Dock & 4-Gradient Glass Tokens

- Apply `animate(navPillEl, { transform: 'scale(1.06)' }, { type: spring, stiffness: 360, damping: 24 })` on desktop/popover links and mobile `[data-bottom-dock]` (`md:hidden`, `display: none` at `>= 768px`, `min-height: 44px`).
- Never use CSS-only `:hover` transitions or `background-blend-mode: screen` washout; bind canonical tokens `--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur` (`20px` light / `24px` dark), `--glass-highlight` ONCE per mode + aliases (`--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`, `--bg-glass`, `--border-hairline`, `--glass-specular`, `--header-scrolled-bg`, `--header-scrolled-fg`), include `@supports not (backdrop-filter: blur(1px))` solid fallback, enforce NO glass stacked on glass, and zero colored glow / neon outline.

