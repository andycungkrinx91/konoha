# Angular 20+ Signals UI Expert & Modern UX Blueprints

Canonical UI architecture and production blueprints for **Angular 20+ (Standalone Components, Signals, `@for`/`@if`, hand-written SCSS)** web applications delivering **Modern Glassmorphism, Full Motion, Scroll Interaction Effects, Unique Modern Navigation Menus, Interactive Hero Banner Carousels, and Zero-Slop Quality Gates**.

---

## Core UI/UX Mandates (Angular 20+ Standalone & Signals)

1. **Brief-Driven Dynamic Composition & Hand-Written SCSS**:
   - Derive views, component composition, and `app.routes.ts` from the 9-field design brief (`build_from_text` / `build_from_source`).
   - Author hand-written SCSS (`styles.scss` custom properties `--bg-canvas`, `--bg-surface`, `--bg-glass`, `--text-primary`, `--text-muted`, `--border-hairline`, `--accent-primary`) with WCAG AA (`>= 4.5:1`) contrast. Never force Tailwind into greenfield Angular apps.
2. **4-Gradient Color System, Uniform Glassmorphism & Scrolled-Header Contrast**:
   - Apply non-purple 4-stop / 4-color gradient (`--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`; strictly ban ALL purple/violet/indigo/fuchsia colors and `background-blend-mode: screen` washout) via `var(--grad-*)` plus explicit `--header-scrolled-bg` / `--header-scrolled-fg` scrolled sticky header contrast (`>= 4.5:1` across `light`, `dark`, `system`).
   - Enforce **uniform frosted glass** (`backdrop-filter: blur(18px) saturate(180%)`, translucent `rgba` surface, consistent `1px` hairline border, specular `inset 0 1px 0` glow) across ALL cards (`product`, `feature`, `bento`, `metric`, `content` **and nested/inner cards**), banners, carousels, nav/popovers/menus, and mobile dock; ban plain white/opaque cards (`bg-[var(--bg-surface)]`) and ad-hoc corner tints.
3. **Full Motion Choreography (`motion` JS API), Drag Touch Safety & Runtime Hygiene**:
   - All 5 surface categories (**cards, banners, carousels, scroll effects, and menu/dock effects**) MUST animate via full Motion physics (`'motion'` `animate`, `inView`, `scroll`, `stagger`, `spring` — see `jonin-skill/motion-angular` — combined with signal-driven physics or `animate.enter`/`animate.leave`, never CSS-only `:hover` or transition effects) inside `afterNextRender()` + `NgZone.runOutsideAngular()` + `DestroyRef.onDestroy()`. Enforce `touch-action: none` on `@use-gesture`/drag targets, `@media (prefers-reduced-motion: reduce)`, **ban on `THREE.Clock`** (`THREE.Timer` or RAF delta), and zero console/browser/build warnings.
4. **Seeded Desktop Nav + Mobile-Only Bottom Dock (Zero Hamburger)**:
   - Follow seeded `desktop_nav_pattern` (`floating-frosted-capsule`, `split-command-pill`, `compact-side-rail`, `editorial-popover-bar` — `14px-16px` / `0.9375rem`, `>= 44x44px`, `RouterLink`/`RouterLinkActive`, `Escape`/keyboard, zero duplicate nav DOM). On mobile (`< 768px`), render ONLY mobile-only `data-bottom-dock` (`@media (min-width: 768px) { display: none; }` so never visible on desktop); strictly ban hamburger toggles, mobile drawers, slide-out menus, and oversized full-screen display-font menu overlays (`>= 24px` nav links or `100vh`/`inset: 0`).
5. **Full-Width Photographic Hero Banner Carousel & Frameless 3D**:
   - Hero banner must be full-width edge-to-edge (`width: 100%`, `min-height: 78dvh`, no `max-width`/boxed/rounded card wrapper) and render a full-bleed photographic `<img>` banner (`object-cover`; ban boxed SVG placeholder cards); hero 3D object renders transparent and frameless proportional to slides (no box, border, opaque bg, or white panel). Enforce `>= 4` slides, `aria-roledescription="carousel"`, prev/next, dots, `ArrowLeft`/`ArrowRight`, swipe, pause, and reduced-motion static behavior.
6. **Konoha Signature, Real-Time Dev & Zero-Slop Gate**:
   - Include `<meta name="generator" content="Build by konoha">` in `src/index.html` and visible `Build by konoha` in `<footer>`.
   - Use `@phosphor-icons/web` or hand-exported inline SVGs (never `lucide-angular`, zero emojis).
   - Preview continuously via `konoha dev` / `rtk pnpm dev` (`live_browser_monitor`), verify `pnpm audit --audit-level=high` (`0` CVEs), `rtk npx aislop scan --changes` (`100/100`), and `pnpm run lint && pnpm run build` (`0` errors, `0` warnings).

---

## Canonical Production Blueprints (Angular 20+ Signals)

### Blueprint 1: `src/styles.scss` (Gluck + Aurem Dark-First Glass, 3-Theme & Bento Grid Baseline)

```scss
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
  --grad-1: #f59e0b;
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
  --text-muted: #57534e;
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

.bento-shell { max-width: var(--container-max); margin: 0 auto; padding-block: var(--section-pad-y); }
.bento-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1.5rem; }
.bento-tile { min-height: 303px; }
.bento-tile.featured { grid-column: span 2; grid-row: span 2; min-height: 635px; }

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
.ctrl-btn {
  background: linear-gradient(145deg, var(--bg-glass), color-mix(in srgb, var(--bg-canvas) 62%, transparent));
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
  border: 1px solid var(--border-hairline);
  box-shadow: var(--glass-specular);
  border-radius: 20px;
}

:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
```

### Blueprint 2: `signature-nav.component.ts` (Floating Glass Nav + Scroll Progress Signal)

```ts
import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  input,
  signal,
  viewChild
} from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { animate, scroll, spring } from 'motion';

export interface NavEntry {
  label: string;
  route: string;
}

@Component({
  selector: 'app-signature-nav',
  standalone: true,
  imports: [RouterLink, RouterLinkActive],
  template: `
    <header class="nav-shell" [class.scrolled]="scrolled()">
      <div #scrollMeter class="scroll-meter" aria-hidden="true"></div>
      <div class="nav-capsule" [class.glass-surface]="scrolled()" [style.background]="scrolled() ? 'var(--header-scrolled-bg)' : null" [style.color]="scrolled() ? 'var(--header-scrolled-fg)' : null">
        <a routerLink="/" class="brand">{{ brandName() }}</a>

        <nav aria-label="Primary navigation" class="desktop-links">
          @for (item of links(); track item.route) {
            <a [routerLink]="item.route" routerLinkActive="is-active" (pointerenter)="pulse($event.target, 1.05)" (pointerleave)="pulse($event.target, 1)" class="nav-pill">
              {{ item.label }}
            </a>
          }
        </nav>
      </div>
    </header>
  `,
  styles: [`
    .nav-shell { position: sticky; top: 0; z-index: 40; width: 100%; padding: 0.75rem 1.25rem; }
    .scroll-meter { position: fixed; top: 0; left: 0; right: 0; height: 3px; background: var(--grad-mesh); transform-origin: left center; z-index: 50; }
    .nav-capsule { max-width: 1120px; margin: 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: 0.65rem 1rem; border-radius: 16px; }
    .brand { color: inherit; font-weight: 700; text-decoration: none; }
    .desktop-links { display: none; gap: 0.5rem; align-items: center; }
    .nav-pill { min-width: 44px; min-height: 44px; display: inline-flex; align-items: center; padding: 0 0.9rem; font-size: 0.9375rem; border-radius: 12px; color: inherit; text-decoration: none; }
    .nav-pill.is-active { background: var(--grad-mesh); }
    @media (min-width: 768px) { .desktop-links { display: flex; } }
  `]
})
export class SignatureNavComponent {
  readonly brandName = input.required<string>();
  readonly links = input<NavEntry[]>([]);
  readonly scrolled = signal(false);
  private readonly meterRef = viewChild<ElementRef<HTMLElement>>('scrollMeter');
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    afterNextRender(() => {
      const update = () => { this.scrolled.set(window.scrollY > 18); };
      update();
      window.addEventListener('scroll', update, { passive: true });
      const meter = this.meterRef()?.nativeElement;
      const stopMeter = meter ? scroll(animate(meter, { transform: ['scaleX(0)', 'scaleX(1)'] })) : () => {};
      this.destroyRef.onDestroy(() => {
        window.removeEventListener('scroll', update);
        stopMeter();
      });
    });
  }

  pulse(target: EventTarget | null, scale: number): void {
    if (target instanceof HTMLElement && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      animate(target, { transform: `scale(${scale})` }, { type: spring, stiffness: 360, damping: 24 });
    }
  }
}
```

### Blueprint 3: `hero-banner-carousel.component.ts` (Accessible Interactive Hero Banner Carousel)

```ts
import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChild
} from '@angular/core';
import { animate, scroll, stagger, spring } from 'motion';

export interface HeroBannerSlide {
  id: string;
  tag: string;
  headline: string;
  summary: string;
  image: string;
  imageAlt: string;
}

@Component({
  selector: 'app-hero-banner-carousel',
  standalone: true,
  styles: [`
    .carousel-stage { position: relative; width: 100%; min-height: 78dvh; overflow: hidden; display: grid; align-content: end; padding: clamp(2rem, 5vw, 4rem); perspective: 1200px; transform-style: preserve-3d; }
    .hero-banner-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 0; }
    .slide-copy, .controls { position: relative; z-index: 1; }
    .ctrl-btn { min-width: 44px; min-height: 44px; padding: 0 0.9rem; border-radius: 12px; border: 1px solid var(--border-hairline); background: var(--bg-glass); backdrop-filter: blur(18px) saturate(180%); box-shadow: var(--glass-specular); color: var(--text-primary); }
  `],
  template: `
    <section
      #carouselStage
      class="carousel-stage"
      aria-roledescription="carousel"
      aria-label="Featured showcase highlights"
      tabindex="0"
      (keydown)="onKeydown($event)"
      (mouseenter)="paused.set(true)"
      (mouseleave)="paused.set(false)"
      (focusin)="paused.set(true)"
      (focusout)="paused.set(false)"
      (touchstart)="onTouchStart($event)"
      (touchend)="onTouchEnd($event)"
    >
      @if (activeSlide(); as slide) {
        <img #bannerImg class="hero-banner-img" [src]="slide.image" [alt]="slide.imageAlt || slide.headline" />
        <div class="slide-copy slide-3d" aria-live="polite" [attr.data-slide-id]="slide.id">
          <span data-hero-item class="slide-tag">{{ slide.tag }}</span>
          <h1 data-hero-item>{{ slide.headline }}</h1>
          <p data-hero-item>{{ slide.summary }}</p>
        </div>
      }

      <div class="controls">
        <div role="tablist" aria-label="Slide selector" class="dots">
          @for (slide of slides(); track slide.id; let idx = $index) {
            <button
              type="button"
              role="tab"
              class="dot"
              [class.active]="idx === activeIndex()"
              [attr.aria-selected]="idx === activeIndex()"
              [attr.aria-label]="'Slide ' + (idx + 1) + ': ' + slide.headline"
              (click)="goTo(idx)"
            ></button>
          }
        </div>
        <div class="arrows">
          <button type="button" class="ctrl-btn" aria-label="Previous slide" (click)="step(-1)">Prev</button>
          <button type="button" class="ctrl-btn" aria-label="Next slide" (click)="step(1)">Next</button>
        </div>
      </div>
    </section>
  `
})
export class HeroBannerCarouselComponent {
  readonly slides = input.required<HeroBannerSlide[]>();
  readonly intervalMs = input<number>(3400);
  readonly activeIndex = signal(0);
  readonly paused = signal(false);
  readonly activeSlide = computed(() => this.slides()[this.activeIndex()] ?? null);

  private touchStartX: number | null = null;
  private readonly stageRef = viewChild<ElementRef<HTMLElement>>('carouselStage');
  private readonly bannerRef = viewChild<ElementRef<HTMLImageElement>>('bannerImg');
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    afterNextRender(() => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const host = this.stageRef()?.nativeElement;
      const banner = this.bannerRef()?.nativeElement;
      if (host) {
        const items = host.querySelectorAll<HTMLElement>('[data-hero-item]');
        if (items.length > 0) {
          const heroCtrl = animate(items, { opacity: [0, 1], transform: ['translateY(22px)', 'translateY(0px)'] }, { type: spring, stiffness: 260, damping: 24, delay: stagger(0.08) });
          this.destroyRef.onDestroy(() => heroCtrl.stop());
        }
      }
      if (banner && host) {
        const stopScroll = scroll(animate(banner, { transform: ['scale(1.0)', 'scale(1.06)'] }), { target: host });
        this.destroyRef.onDestroy(() => stopScroll());
      }
      if (this.slides().length <= 1) return;
      const timer = setInterval(() => {
        if (!this.paused()) this.step(1);
      }, this.intervalMs());
      this.destroyRef.onDestroy(() => clearInterval(timer));
    });
  }

  goTo(idx: number): void {
    const total = this.slides().length;
    if (!total) return;
    this.activeIndex.set(((idx % total) + total) % total);
    const host = this.stageRef()?.nativeElement;
    if (host && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      animate(host.querySelectorAll('.slide-copy'), { opacity: [0.35, 1], transform: ['translateX(14px)', 'translateX(0px)'] }, { type: spring, stiffness: 280, damping: 26 });
    }
  }

  step(delta: number): void {
    this.goTo(this.activeIndex() + delta);
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.step(1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.step(-1);
    }
  }

  onTouchStart(event: TouchEvent): void {
    this.touchStartX = event.touches[0]?.clientX ?? null;
  }

  onTouchEnd(event: TouchEvent): void {
    if (this.touchStartX === null) return;
    const dx = (event.changedTouches[0]?.clientX ?? this.touchStartX) - this.touchStartX;
    if (Math.abs(dx) > 40) this.step(dx < 0 ? 1 : -1);
    this.touchStartX = null;
  }
}
```

### Blueprint 4: Light/Dark/System Toggle & Mobile-Only Frosted Bottom Dock (`theme-and-dock.component.ts` — Angular 20+ Signals)
```ts
import { Component, DestroyRef, afterNextRender, inject, input, signal, DOCUMENT } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { animate, spring } from 'motion';

type ThemeMode = 'light' | 'dark' | 'system';

@Component({
  selector: 'app-theme-and-dock',
  standalone: true,
  imports: [RouterLink, RouterLinkActive],
  styles: [`
    .theme-pill { min-height: 44px; padding: 0 1rem; border-radius: 999px; font-size: 0.9375rem; color: var(--text-primary); cursor: pointer; }
    .bottom-dock { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(0.75rem + env(safe-area-inset-bottom)); z-index: 910; display: flex; gap: 0.35rem; padding: 0.35rem 0.65rem; border-radius: 999px; backdrop-filter: blur(18px) saturate(180%); }
    @media (min-width: 768px) { .bottom-dock { display: none; } }
    .dock-link { min-height: 44px; display: inline-flex; align-items: center; padding: 0 0.85rem; font-size: 0.9375rem; color: var(--text-primary); text-decoration: none; border-radius: 999px; }
  `],
  template: `
    <button type="button" data-theme-toggle class="glass-surface theme-pill" [attr.aria-pressed]="theme() === 'light'" aria-label="Cycle light, dark, or system theme" (click)="cycleTheme()">
      Theme: {{ theme() }}
    </button>
    <nav data-bottom-dock aria-label="Bottom quick navigation" class="bottom-dock glass-surface">
      @for (item of items(); track item.route) {
        <a [routerLink]="item.route" routerLinkActive="active" (pointerenter)="pulse($event.target, 1.06)" (pointerleave)="pulse($event.target, 1)" class="dock-link">{{ item.label }}</a>
      }
    </nav>
  `
})
export class ThemeAndDockComponent {
  readonly items = input<Array<{ route: string; label: string }>>([]);
  readonly theme = signal<ThemeMode>('system');
  private readonly doc = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    afterNextRender(() => {
      const raw = localStorage.getItem('konoha-theme');
      const saved: ThemeMode = raw === 'light' || raw === 'dark' || raw === 'system' ? raw : 'system';
      this.theme.set(saved);
      this.applyTheme(saved);
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onSys = () => { if (this.theme() === 'system') this.applyTheme('system'); };
      mq.addEventListener('change', onSys);
      this.destroyRef.onDestroy(() => mq.removeEventListener('change', onSys));
    });
  }

  private applyTheme(mode: ThemeMode): void {
    const resolved = mode === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : mode;
    this.doc.documentElement.setAttribute('data-theme', resolved);
  }

  cycleTheme(): void {
    const order: ThemeMode[] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(this.theme()) + 1) % order.length];
    this.theme.set(next);
    localStorage.setItem('konoha-theme', next);
    this.applyTheme(next);
  }

  pulse(target: EventTarget | null, scale: number): void {
    if (target instanceof HTMLElement && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      animate(target, { transform: `scale(${scale})` }, { type: spring, stiffness: 360, damping: 24 });
    }
  }
}
```

### Blueprint 5: Angular Router View Transition (`1000ms`), Safe-Area (`pb-20`), Artistic Error & `.glb` Lazy Viewer
- **Zero-FOUC `src/index.html` + Signal Theme Service**: Initialize `light` / `dark` / `system` from `localStorage` before Angular bootstraps (`<meta name="generator" content="Build by konoha">`, `<html data-scroll-behavior="smooth">` if smooth CSS scroll is enabled), reactive `themeMode = signal<'light' | 'dark' | 'system'>('system')`.
- **Docking Bottom Navigation Menu (`mobile-dock.component.ts`)**: Fixed bottom SCSS dock (`@media (min-width: 768px) { display: none; }`) with animated `@phosphor-icons/web` icon scale on active `RouterLinkActive` + `>= 44x44px` touch targets and `padding-bottom: 5.5rem` clearance.
- **Router Page-Transition Animation (`app.config.ts`)**: Configure `provideRouter(routes, withViewTransitions())` paired with CSS `::view-transition-new(root)` / `animate.enter` (`animation: curtain-reveal 1000ms cubic-bezier(.63, 0, .22, 1)`), bypassed under `prefers-reduced-motion`.
- **Dynamic Artistic 4xx/5xx Error Routes**: Route wildcard `**` and `/error/:code` to `ArtisticErrorComponent`, branching dynamically by HTTP status (`404` vs `500`/5xx) with distinct editorial geometry + glass recovery cards.
- **Interactive `.glb` 3D Model (`@yamanaka` `primary_glb_path`)**: Lazy load `three@0.187.0` + `GLTFLoader` inside `afterNextRender()` + `NgZone.runOutsideAngular()` when an `IntersectionObserver` triggers, using `THREE.Timer` + `THREE.PCFShadowMap` (never `THREE.Clock` or `PCFSoftShadowMap`), rendering a static poster `<img>` immediately before load and disposing geometries/materials/renderer in `DestroyRef.onDestroy()`. Fresh standalone `package.json` (`@angular/core@^22.3.2`, `motion@^15.0.1`, `gsap@^3.15.1`, never `lucide-angular`, visible `Build by konoha` in `<footer>`).
