# Angular 20+ Signals UI Expert & Modern UX Blueprints

Canonical UI architecture and production blueprints for **Angular 20+ (Standalone Components, Signals, `@for`/`@if`, hand-written SCSS)** web applications delivering **Modern Glassmorphism, Full Motion, Scroll Interaction Effects, Unique Modern Navigation Menus, Interactive Hero Banner Carousels, and Zero-Slop Quality Gates**.

---

## Core UI/UX Mandates (Angular 20+ Standalone & Signals)

1. **Brief-Driven Dynamic Composition & Hand-Written SCSS**:
   - Derive views, component composition, and `app.routes.ts` from the 9-field design brief (`build_from_text` / `build_from_source`).
   - Author hand-written SCSS (`styles.scss` custom properties `--bg-canvas`, `--bg-surface`, `--bg-glass`, `--text-primary`, `--text-muted`, `--border-hairline`, `--accent-primary`) with WCAG AA (`>= 4.5:1`) contrast. Never force Tailwind into greenfield Angular apps.
2. **4-Gradient Color System, Uniform Glassmorphism & Scrolled-Header Contrast**:
   - Apply 4-stop / 4-color gradient (`--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`) plus explicit `--header-scrolled-bg` / `--header-scrolled-fg` scrolled sticky header contrast (`>= 4.5:1` across `light`, `dark`, `system`).
   - Enforce **uniform frosted glass** (`backdrop-filter: blur(18px) saturate(180%)`, translucent `rgba` surface, consistent `1px` hairline border, specular `inset 0 1px 0` glow) across ALL cards (`product`, `feature`, `bento`, `metric`, `content` **and nested/inner cards**), nav, and dock; ban plain white/opaque cards and ad-hoc corner tints.
3. **Full Card Motion, Drag Touch Safety & Runtime Hygiene**:
   - Every card animates natively via signal-driven CSS transforms, `animate.enter`/`animate.leave`, `'motion'` (`animate`, `inView`, `scroll`, `stagger`, `spring` — see `jonin-skill/motion-angular`), or `@angular/animations` inside `afterNextRender()` + `NgZone.runOutsideAngular()` + `DestroyRef.onDestroy()`. Enforce `touch-action: none` on `@use-gesture`/drag targets, `@media (prefers-reduced-motion: reduce)`, **ban on `THREE.Clock`** (`THREE.Timer` or RAF delta), and zero console/browser/build warnings.
4. **Seeded Desktop Nav + Mobile-Only Bottom Dock (Zero Hamburger)**:
   - Follow seeded `desktop_nav_pattern` (`floating-frosted-capsule`, `split-command-pill`, `compact-side-rail`, `editorial-popover-bar` — `14px-16px` / `0.9375rem`, `>= 44x44px`, `RouterLink`/`RouterLinkActive`, `Escape`/keyboard, zero duplicate nav DOM). On mobile (`< 768px`), render ONLY mobile-only `data-bottom-dock` (`@media (min-width: 768px) { display: none; }` so never visible on desktop); strictly ban hamburger toggles, mobile drawers, slide-out menus, and oversized full-screen display-font menu overlays (`>= 24px` nav links or `100vh`/`inset: 0`).
5. **Full-Width Interactive Hero Banner Carousel & Frameless 3D**:
   - Hero banner must be full-width edge-to-edge (`width: 100%`, no `max-width`/boxed/rounded wrapper); hero 3D object renders transparent and frameless proportional to slides (no box, border, opaque bg, or white panel). Enforce `>= 4` slides, `aria-roledescription="carousel"`, prev/next, dots, `ArrowLeft`/`ArrowRight`, swipe, pause, and reduced-motion static behavior.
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
  --border-hairline: rgba(244, 239, 236, 0.18);
  --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 16px 40px rgba(0, 0, 0, 0.28);
  --accent-primary: #38bdf8;
  --grad-1: #f59e0b;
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
  --text-muted: #57534e;
  --border-hairline: rgba(12, 10, 10, 0.14);
  --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 14px 36px rgba(12, 10, 10, 0.1);
}

body {
  background-color: var(--bg-canvas);
  background-image: var(--grad-ambient);
  color: var(--text-primary);
}

.bento-shell { max-width: var(--container-max); margin: 0 auto; padding-block: var(--section-pad-y); }
.bento-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1.5rem; }
.bento-tile { min-height: 303px; transition: transform 400ms cubic-bezier(0.16, 1, 0.3, 1); }
.bento-tile.featured { grid-column: span 2; grid-row: span 2; min-height: 635px; }
.bento-tile:hover { transform: scale(1.07); }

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
  afterNextRender,
  inject,
  input,
  signal
} from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';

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
      <div class="scroll-meter" [style.transform]="'scaleX(' + scrollProgress() + ')'" aria-hidden="true"></div>
      <div class="nav-capsule" [class.glass-surface]="scrolled()">
        <a routerLink="/" class="brand">{{ brandName() }}</a>

        <nav aria-label="Primary navigation" class="desktop-links">
          @for (item of links(); track item.route) {
            <a [routerLink]="item.route" routerLinkActive="is-active" class="nav-pill">
              {{ item.label }}
            </a>
          }
        </nav>

        <button
          type="button"
          class="menu-trigger"
          [attr.aria-expanded]="drawerOpen()"
          aria-controls="ng-mobile-drawer"
          (click)="drawerOpen.set(!drawerOpen())"
        >
          {{ drawerOpen() ? 'Close' : 'Menu' }}
        </button>
      </div>

      @if (drawerOpen()) {
        <nav id="ng-mobile-drawer" aria-label="Mobile navigation" class="glass-surface mobile-drawer">
          @for (item of links(); track item.route) {
            <a [routerLink]="item.route" class="drawer-link" (click)="drawerOpen.set(false)">
              {{ item.label }}
            </a>
          }
        </nav>
      }
    </header>
  `,
  styles: [`
    .nav-shell { position: sticky; top: 0; z-index: 40; width: 100%; padding: 0.75rem 1.25rem; }
    .scroll-meter {
      position: fixed; top: 0; left: 0; right: 0; height: 3px;
      background: var(--grad-mesh); transform-origin: left center; z-index: 50;
    }
    .nav-capsule {
      max-width: 1120px; margin: 0 auto; display: flex; align-items: center;
      justify-content: space-between; gap: 1rem; padding: 0.65rem 1rem; border-radius: 16px;
    }
    .brand { color: var(--text-primary); font-weight: 700; text-decoration: none; }
    .desktop-links { display: none; gap: 0.5rem; align-items: center; }
    .nav-pill, .drawer-link, .menu-trigger {
      min-width: 44px; min-height: 44px; display: inline-flex; align-items: center;
      padding: 0 0.9rem; font-size: 0.9375rem; border-radius: 12px; color: var(--text-primary); text-decoration: none;
    }
    .mobile-drawer { margin: 0.5rem 0 0 auto; max-width: 20rem; padding: 0.65rem; display: flex; flex-direction: column; gap: 0.25rem; }
    @media (min-width: 900px) {
      .desktop-links { display: flex; }
      .menu-trigger, .mobile-drawer { display: none; }
    }
  `]
})
export class SignatureNavComponent {
  readonly brandName = input.required<string>();
  readonly links = input<NavEntry[]>([]);
  readonly scrolled = signal(false);
  readonly scrollProgress = signal(0);
  readonly drawerOpen = signal(false);
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    afterNextRender(() => {
      const update = () => {
        const doc = document.documentElement;
        const maxY = Math.max(1, doc.scrollHeight - window.innerHeight);
        this.scrolled.set(window.scrollY > 18);
        this.scrollProgress.set(Math.min(1, Math.max(0, window.scrollY / maxY)));
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape' && this.drawerOpen()) this.drawerOpen.set(false);
      };
      update();
      window.addEventListener('scroll', update, { passive: true });
      window.addEventListener('keydown', onKey);
      this.destroyRef.onDestroy(() => {
        window.removeEventListener('scroll', update);
        window.removeEventListener('keydown', onKey);
      });
    });
  }
}
```

### Blueprint 3: `hero-banner-carousel.component.ts` (Accessible Interactive Hero Banner Carousel)

```ts
import {
  Component,
  DestroyRef,
  afterNextRender,
  computed,
  inject,
  input,
  signal
} from '@angular/core';

export interface HeroBannerSlide {
  id: string;
  tag: string;
  headline: string;
  summary: string;
}

@Component({
  selector: 'app-hero-banner-carousel',
  standalone: true,
  styles: [`
    .carousel-stage { perspective: 1200px; transform-style: preserve-3d; }
    .slide-3d { transform: perspective(1200px) rotateY(0deg) translateZ(0); animation: ngSlide3d 520ms cubic-bezier(0.16, 1, 0.3, 1); }
    @keyframes ngSlide3d { from { opacity: 0.45; transform: perspective(1200px) rotateY(7deg) translateZ(-28px); } to { opacity: 1; transform: perspective(1200px) rotateY(0deg) translateZ(0); } }
  `],
  template: `
    <section
      class="glass-surface carousel-stage"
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
        <div class="slide-copy slide-3d" aria-live="polite" [attr.data-slide-id]="slide.id">
          <span class="slide-tag">{{ slide.tag }}</span>
          <h1>{{ slide.headline }}</h1>
          <p>{{ slide.summary }}</p>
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
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    afterNextRender(() => {
      if (this.slides().length <= 1) return;
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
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

### Blueprint 4: Dark/Light Toggle & Frosted Bottom Dock (`theme-and-dock.component.ts` — Angular 20+ Signals)
```ts
import { Component, OnInit, inject, input, signal, DOCUMENT } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';

@Component({
  selector: 'app-theme-and-dock',
  standalone: true,
  imports: [RouterLink, RouterLinkActive],
  styles: [`
    .theme-pill { min-height: 44px; padding: 0 1rem; border-radius: 999px; font-size: 0.9375rem; color: var(--text-primary); cursor: pointer; }
    .bottom-dock { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(0.75rem + env(safe-area-inset-bottom)); z-index: 910; display: flex; gap: 0.35rem; padding: 0.35rem 0.65rem; border-radius: 999px; backdrop-filter: blur(18px) saturate(180%); }
    .dock-link { min-height: 44px; display: inline-flex; align-items: center; padding: 0 0.85rem; font-size: 0.9375rem; color: var(--text-primary); text-decoration: none; border-radius: 999px; }
    :host-context(.hero-carousel-stage) .slide-3d { transform: perspective(1200px) rotateY(0deg) translateZ(0); animation: ngSlide3d 520ms cubic-bezier(0.16, 1, 0.3, 1); }
    @keyframes ngSlide3d { from { opacity: 0.45; transform: perspective(1200px) rotateY(7deg) translateZ(-28px); } to { opacity: 1; transform: perspective(1200px) rotateY(0deg) translateZ(0); } }
  `],
  template: `
    <button type="button" data-theme-toggle class="glass-surface theme-pill" [attr.aria-pressed]="theme() === 'light'" aria-label="Toggle dark or light theme" (click)="toggleTheme()">
      {{ theme() === 'dark' ? 'Light mode' : 'Dark mode' }}
    </button>
    <nav data-bottom-dock aria-label="Bottom quick navigation" class="bottom-dock glass-surface">
      @for (item of items(); track item.route) {
        <a [routerLink]="item.route" routerLinkActive="active" class="dock-link">{{ item.label }}</a>
      }
    </nav>
  `
})
export class ThemeAndDockComponent implements OnInit {
  readonly items = input<Array<{ route: string; label: string }>>([]);
  readonly theme = signal<'dark' | 'light'>('dark');
  private readonly doc = inject(DOCUMENT);

  ngOnInit(): void {
    const saved = localStorage.getItem('konoha-theme') === 'light' ? 'light' : 'dark';
    this.theme.set(saved);
    this.doc.documentElement.setAttribute('data-theme', saved);
  }

  toggleTheme(): void {
    const next = this.theme() === 'dark' ? 'light' : 'dark';
    this.theme.set(next);
    this.doc.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('konoha-theme', next);
  }
}
```

### Blueprint 5: Angular Router View Transition (`1000ms`), Safe-Area (`pb-20`), Artistic Error & `.glb` Lazy Viewer
- **Zero-FOUC `src/index.html` + Signal Theme Service**: Initialize `light` / `dark` / `system` from `localStorage` before Angular bootstraps (`<meta name="generator" content="Build by konoha">`), reactive `themeMode = signal<'light' | 'dark' | 'system'>('dark')`.
- **Docking Bottom Navigation Menu (`mobile-dock.component.ts`)**: Fixed bottom SCSS dock (`@media (max-width: 900px)`) with animated `@phosphor-icons/web` icon scale on active `RouterLinkActive` + `>= 44x44px` touch targets and `padding-bottom: 5.5rem` clearance.
- **Router Page-Transition Animation (`app.config.ts`)**: Configure `provideRouter(routes, withViewTransitions())` paired with CSS `::view-transition-new(root)` / `animate.enter` (`animation: curtain-reveal 1000ms cubic-bezier(.63, 0, .22, 1)`), bypassed under `prefers-reduced-motion`.
- **Dynamic Artistic 4xx/5xx Error Routes**: Route wildcard `**` and `/error/:code` to `ArtisticErrorComponent`, branching dynamically by HTTP status (`404` vs `500`/5xx) with distinct editorial geometry + glass recovery cards.
- **Interactive `.glb` 3D Model (`@yamanaka` `primary_glb_path`)**: Lazy load `three@0.187.0` + `GLTFLoader` inside `afterNextRender()` + `NgZone.runOutsideAngular()` when an `IntersectionObserver` triggers, rendering a static poster `<img>` immediately before load and disposing geometries/materials/renderer in `DestroyRef.onDestroy()`. Fresh standalone `package.json` (`@angular/core@^22.3.2`, `motion@^15.0.1`, `gsap@^3.15.1`, never `lucide-angular`, visible `Build by konoha` in `<footer>`).
