---
name: jonin-skill/reference-style-design
description: Default Artistic/Cinematic Reference Style Design (Gluck + Aurem measured baseline), 20+ seeded font pool, 4-color gradient system, 3-theme zero-FOUC switcher, surface opt-out, 3-agent collaboration, and 17 cross-framework standards.
---

# Jonin Reference Style Design System (Gluck + Aurem Baseline)

Author a project-tailored **Reference Style Board** anchored in this measured visual architecture **before writing any application code from scratch**.

## 1. Layout Rhythm & Asymmetric Bento Architecture
- **Container & Section Breathing Room**: `1300px` max-width centered container (`padding-inline: clamp(1.25rem, 3vw, 2.5rem)`) paired with generous `160px-200px` (`clamp(10rem, 14vw, 12.5rem)`) vertical chapter rhythm.
- **3-Column Bento / Masonry Matrix**: `333x303px` base module cells with featured `665x635px` (`2x2` span) focal showcases; clean 2-col tablet (`768px`) and single-col fluid (`375px`) collapse without horizontal overflow.
- **Negative Space Discipline**: Generous quiet fields around typography and 3D/artwork viewports; crisp `1px` hairline dividers (`rgba(244, 239, 236, 0.14)`).

## 2. Editorial Display Typography & 20+ Font Pool
- **Display Scale**: `120px / 90px / 60px` (`clamp(3.25rem, 8vw, 7.5rem)`), tight line-height (`1.04-1.08`), aggressive editorial tracking (`-4px` to `-6px`).
- **Body Scale**: `16px / 26px` (`1rem`, `1.625` line-height) for crisp long-form clarity.
- **Anti-Monoculture Rule**: NEVER lock builds to 1 default typeface. Pick a display + body pairing per build from the `20+` font pool in `src/mcp/build_spec_common.ts` (`CURATED_FONT_POOL`). The pick is seeded from the project name (`createSeededRandom`, mulberry32 over an FNV hash), so one project always gets the same pairing and two projects still differ:
  - `Syne` + `Plus Jakarta Sans`, `Cormorant Garamond` + `Inter Variable`, `Instrument Serif` + `DM Sans`, `Clash Display` + `Satoshi`, `Space Grotesk` + `Geist`, `Fraunces` + `Manrope`, `Playfair Display` + `Work Sans`, `Bodoni Moda` + `Figtree`, `Boska` + `Outfit`, `Unbounded` + `Karla`, `Cabinet Grotesk` + `Switzer`, `Bricolage Grotesque` + `Onest`, `Newsreader` + `Sora`, `Young Serif` + `Be Vietnam Pro`, `Gloock` + `Archivo`, `Erode` + `Sentient`, `Cinzel` + `Lato`, `Libre Baskerville` + `Public Sans`, `Bebas Neue` + `Rubik`, `Oswald` + `Source Sans 3`, `DM Serif Display` + `Plus Jakarta Sans`, `Prata` + `Albert Sans`.

## 3. Palette, 4-Gradient Color System & Full Glassmorphism
- **Dark-First Foundation**: Base Ink `#0c0a0a`, Bone Ink `#f4efec`, WCAG AA contrast `>= 4.5:1` verified on all text/icon surfaces.
- **4-Gradient Color System (Ambient Canvas, Mesh, Hero & Accent Surfaces)**: Generate a distinct 4-stop / 4-color harmonized gradient palette (`colors: [c1, c2, c3, c4]`) per build inside `design_tokens.gradient_palette`, bind `--grad-1`..`--grad-4`, `--grad-mesh` (4-stop linear gradient), and `--grad-ambient` (4-point layered radial mesh), and apply `var(--grad-*)` on ambient canvas, mesh, hero/banner glow, card sheen/accents, and active nav indicators (never use `background-blend-mode: screen` washout, flat single-color, or 2-stop stock shells).
- **Uniform Glassmorphism Across ALL Surfaces**: Enforce identical frosted-glass styling across every surface — **all cards (`product`, `feature`, `bento`, `metric`, `content` and any nested/inner card), banners, carousels/controls, desktop nav/popovers/menus, and mobile dock** — using `backdrop-filter: blur(18px) saturate(180%)`, translucent `rgba` `--bg-glass`, consistent `1px` luminous hairline border (`--border-hairline`), specular `inset 0 1px 0` inner-glow (`--glass-specular`), and `>= 4.5:1` contrast. Ban plain white/opaque cards (`bg-white`, `bg-[var(--bg-surface)]`) and ad-hoc corner tints.
  ```css
  body {
    background-color: var(--bg-canvas);
    background-image: var(--grad-ambient);
    color: var(--fg-primary);
  }
  .artistic-glass {
    background: linear-gradient(145deg, var(--bg-glass), color-mix(in srgb, var(--bg-canvas) 62%, transparent));
    backdrop-filter: blur(18px) saturate(180%);
    -webkit-backdrop-filter: blur(18px) saturate(180%);
    border: 1px solid var(--border-hairline);
    box-shadow: var(--glass-specular);
    border-radius: 22px;
  }
  ```
- **3 Theme Modes & Scrolled-Header Contrast (`light`, `dark`, `system`)**: Zero-FOUC inline `<head>` script resolves `localStorage.getItem('konoha-theme') || 'system'` + `window.matchMedia('(prefers-color-scheme: dark)')` before first paint. Sticky/scrolled headers must bind explicit contrast-checked `--header-scrolled-bg` and `--header-scrolled-fg` tokens (`>= 4.5:1` on text, links, buttons across `light`, `dark`, and `system`; never inherit un-checked tokens).

## 4. Motion Choreography, Full-Width Hero, Runtime Hygiene & Mobile-Only Dock
- **Zero Purple Policy Across All 4 Frameworks**: Strictly prohibit ALL purple, violet, indigo, fuchsia, and magenta colors (`#6366f1`, `#4f46e5`, `#8b5cf6`, `#7c3aed`, `#a855f7`, `#d946ef`, `#ec4899`, `bg-purple-*`, `bg-violet-*`, `bg-indigo-*`, `from-indigo-*`, `bg-fuchsia-*`) in CSS tokens, gradients, Tailwind utilities, SVG fills, and 3D lighting across Next.js, SvelteKit, Nuxt, and Angular.
- **Timing Curve, Drag Touch Safety & Hover**: Expo-out / spring physics across `200ms / 400ms / 600ms / 1000ms` tiers with smooth `scale(1.07)` GPU-composited image/card hover. Apply `touch-action: none` on every `@use-gesture` or drag target so runtime gesture warnings never fire.
- **Full Framer Motion Choreography Across ALL 5 Surface Categories (NOT CSS Effects Alone)**: Never ship bare CSS `transition:` or `@keyframes` hover effects by themselves. All 5 surface categories MUST use framework-native Motion choreography (`motion/react` on Next.js, `svelte/motion` + `motion` on SvelteKit, `motion-v` + `motion` on Nuxt, `motion` JS API + Signals on Angular) with `@media (prefers-reduced-motion: reduce)` guards:
  1. **All cards** (`product`, `feature`, `bento`, `metric`, `content`, nested/inner): spring entrance/reveal, hover tilt/elevation, tap feedback.
  2. **Banners**: full-width `w-full` stage + Motion entrance stagger + scroll parallax (`useScroll`/`useTransform`/`scroll()`).
  3. **Carousels**: `AnimatePresence` / spring slide transitions (`3400ms`, `perspective: 1200px`, keyboard/swipe/pause — never bare CSS `transition:`).
  4. **Scroll effects**: mandatory `useScroll`/`useTransform`/`whileInView` or `scroll()`/`inView()`/`IntersectionObserver` + scroll progress bar.
  5. **Menu & dock effects**: Motion active-pill morphing (`layoutId` or spring glide), `AnimatePresence`/spring popover & dock magnification, and `--header-scrolled-bg`/`--header-scrolled-fg` scrolled glass transition.
- **Creative Hero Architecture Variety (`hero_layout_pattern`, Carousel Optional)**: Never lock every build to one carousel template. Seed `design_tokens.hero_layout_pattern` across creative full-width `w-full` compositions (`asymmetric-editorial-split`, `spatial-stage-spotlight`, `kinetic-type-curtain`, `bento-mosaic-showcase`, or `cinematic-3d-carousel` when multi-slide fits). Hero stages MUST span full width (`width: 100%`, zero `max-width` box, zero inset side-column card, zero rounded card frame) and render either a real photographic `<img>` / `<picture>` (`object-cover`) or a frameless transparent `.glb` / 3D canvas (no opaque/white panel; ban SVG-only placeholder hero cards). When using `cinematic-3d-carousel`, ship minimum `4` slides, `aria-roledescription="carousel"`, `perspective: 1200px`, prev/next/dot (`role="tab"`) buttons, `ArrowLeft`/`ArrowRight`, swipe, pause, and `3400ms` interval.
- **Route Page-Transition Animation**: Expanding `1000ms cubic-bezier(.63, 0, .22, 1)` wipe/veil across route navigations:
  - Next.js: `app/template.tsx` (`motion/react` `AnimatePresence` / curtain overlay)
  - Nuxt 4: `app.pageTransition` in `nuxt.config.ts` (`duration: 1000`, `cubic-bezier(.63,0,.22,1)`)
  - SvelteKit 2/3: `onNavigate` / `afterNavigate` curtain + `view-transition` / Svelte transition
  - Angular 20+: Router `animate.enter` / `animate.leave` + overlay signal trigger
- **Seeded Desktop Menu Variety & Mobile-Only Bottom Dock (Zero Hamburger)**: Never lock builds to a single desktop nav layout; select `design_tokens.desktop_nav_pattern` across `>= 3` compact frosted-glass patterns (`floating-frosted-capsule`, `split-command-pill`, `compact-side-rail`, `editorial-popover-bar` — `14px-16px` nav items, `min-height: 44px`). On mobile (`< 768px`), render ONLY the mobile-only bottom dock (`data-bottom-dock`, `md:hidden` / `display: none` at `>= 768px` so never visible on desktop, `env(safe-area-inset-bottom)`, `padding-bottom: 5.5rem` clearance, zero duplicate nav DOM). Strictly ban hamburger toggles, mobile drawers, slide-out menus, `>= 24px` nav links, and full-viewport menu overlays.

## 5. Icons, Admin Parity, Error Pages, Packaging & 3-Agent Contract
- **Icons**: Default to Phosphor Icons (`@phosphor-icons/react`, `@phosphor-icons/svelte`, `@phosphor-icons/web`, `@phosphor-icons/vue`) or hand-exported inline SVGs; zero emojis/emoticons. Note: `lucide-vue-next`, `lucide-svelte`, and `lucide-angular` are deprecated and banned (`@lucide/*@1.87.0` is only noted as current if an external design system explicitly requires Lucide).
- **Admin Dashboard Parity**: Whenever dashboards/admin panels exist in the brief, enforce full frosted glass surfaces, the 4-color gradient palette, subtle radial glow, and animated metric cards/charts/table rows.
- **Custom Dynamic Artistic 4xx / 5xx Error Pages**: Never lock error states to one bland layout. Distinct visual treatments per status class (`404` spatial drift artwork vs `500` fracture recovery art): Next.js `app/not-found.tsx` + `app/error.tsx` + `app/global-error.tsx`, Nuxt `error.vue`, SvelteKit `src/routes/+error.svelte`, Angular dedicated error/wildcard views.
- **Fresh Independent `package.json`**: Always generate a clean standalone `package.json` tailored to the target framework (never tied to Konoha's workspace root `package.json`).

### Mandatory 3-Agent Collaboration (`@jonin` + `@chunin` + `@yamanaka`)
| Agent | Mandatory Responsibility | Output Contract |
|---|---|---|
| `@chunin` | Query latest stable npm versions before scaffolding; inspect online design refs via Playwright REA | Verified version lock + REA notes |
| `@yamanaka` | Synthesize 1 interactive `.glb` 3D hero/feature model + high-res static poster image | `primary_glb_path` + scroll-driven lazy loader + static poster fallback |
| `@jonin` | Author Reference Style Board + 9-field brief; build all UI, motion, 3-theme switcher, 4xx/5xx & ship | `0` lint/check/build/audit errors + `100/100` `rtk npx aislop` + `Build by konoha` |

### Chunin Latest Verified npm Baseline
| Package | Baseline Target | Role |
|---|---|---|
| `next` | `16.5.0` | Next.js App Router (min compat `Next.js 16.3+`) |
| `nuxt` | `4.7.1` | Nuxt Vue SSR/SSG (min compat `Nuxt 4.3+`) |
| `svelte` / `@sveltejs/kit` | `5.60.2` / `3.5.0` | SvelteKit Runes web app |
| `@angular/core` | `22.3.2` | Angular standalone + Signals (`Angular 20+ Signals` compat) |
| `three` | `0.187.0` | Interactive scroll-driven `.glb` 3D scene |
| `motion` / `framer-motion` | `15.0.1` | Spring/scroll/transition choreography |
| `gsap` | `3.15.1` | Timeline & pinned scroll orchestration |
| `tailwindcss` | `4.3.5` | Custom-scaled utility CSS (Next.js / optional Nuxt) |

## 6. Reference Style Board Template (Mandatory Pre-Code Deliverable)
Author a project-tailored **Reference Style Board** inside your workspace design brief before scaffolding any route or component:
1. **Selected Font Pair (`CURATED_FONT_POOL`)**: Record chosen display face (`-4px..-6px` tracking, `120/90/60px` scale) + body face (`16/26px`).
2. **Seeded 4-Color Gradient (`c1..c4`)**: Record exact light/dark surface tokens, Ink `#0c0a0a`, Bone `#f4efec`, and computed WCAG AA contrast ratios (`>= 4.5:1`). The pick is seeded from the project name, so a rerun of the same build reproduces the same palette.
3. **Bento Grid & Hero Pattern Map**: Record chosen `hero_layout_pattern` (`w-full` split/spatial/curtain/bento stage, or multi-slide `>= 4`-slide `3400ms` carousel if warranted), seeded desktop nav (`desktop_nav_pattern`), featured `665x635` (`2x2`) centerpiece, and `333x303` animated glassmorphic cards inside `1300px` max width (`160px-200px` section padding).
4. **Yamanaka 3D Asset & Poster Contract**: Document `primary_glb_path`, scroll-progress rotation/camera spline, `IntersectionObserver` lazy mount, and static WebP/AVIF poster fallback for WebGL-off/reduced-motion clients.
5. **Transition & Error Route Map**: Map the `1000ms cubic-bezier(.63, 0, .22, 1)` page transition curtain and distinct `404` / `500` error compositions across routes.

## 7. Zero-FOUC 3-Theme Token & Inline Switcher Baseline
Include an inline synchronous `<head>` theme resolver in every framework root shell before stylesheet paint:
```html
<script>
  (() => {
    const k = 'konoha-theme';
    const pref = localStorage.getItem(k) || 'system';
    const dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    const mode = dark ? 'dark' : 'light';
    document.documentElement.dataset.theme = mode;
    document.documentElement.dataset.themePreference = pref;
    document.documentElement.style.colorScheme = mode;
  })();
</script>
```
Define semantic CSS variables for both `[data-theme="dark"]` (Ink `#0c0a0a` ground, Bone `#f4efec` foreground) and `[data-theme="light"]` (Bone `#f4efec` ground, Ink `#0c0a0a` foreground), wired directly to the 4-color build gradient (`--grad-1..--grad-4`):
```css
:root, [data-theme="light"] {
  --bg-canvas: #f4efec;
  --bg-surface: #ffffff;
  --bg-glass: rgba(255, 255, 255, 0.72);
  --fg-primary: #0c0a0a;
  --fg-muted: #524b47;
  --border-hairline: rgba(12, 10, 10, 0.14);
  --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 14px 36px rgba(12, 10, 10, 0.1);
  --header-scrolled-bg: rgba(244, 239, 236, 0.92);
  --header-scrolled-fg: #0c0a0a;
  --grad-1: #f59e0b;
  --grad-2: #f43f5e;
  --grad-3: #0ea5e9;
  --grad-4: #14b8a6;
  --grad-mesh: linear-gradient(135deg, var(--grad-1) 0%, var(--grad-2) 34%, var(--grad-3) 68%, var(--grad-4) 100%);
  --grad-ambient: radial-gradient(circle at 14% 18%, color-mix(in srgb, var(--grad-1) 24%, transparent) 0%, transparent 48%), radial-gradient(circle at 86% 16%, color-mix(in srgb, var(--grad-2) 22%, transparent) 0%, transparent 46%), radial-gradient(circle at 78% 82%, color-mix(in srgb, var(--grad-3) 20%, transparent) 0%, transparent 52%), radial-gradient(circle at 18% 84%, color-mix(in srgb, var(--grad-4) 22%, transparent) 0%, transparent 50%);
}
[data-theme="dark"] {
  --bg-canvas: #0c0a0a;
  --bg-surface: #171414;
  --bg-glass: rgba(18, 15, 16, 0.68);
  --fg-primary: #f4efec;
  --fg-muted: #b6ada7;
  --border-hairline: rgba(244, 239, 236, 0.18);
  --glass-specular: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 16px 40px rgba(0, 0, 0, 0.28);
  --header-scrolled-bg: rgba(12, 10, 10, 0.92);
  --header-scrolled-fg: #f4efec;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg-canvas: #0c0a0a;
    --bg-surface: #171414;
    --bg-glass: rgba(18, 15, 16, 0.68);
    --fg-primary: #f4efec;
    --fg-muted: #b6ada7;
    --border-hairline: rgba(244, 239, 236, 0.18);
    --header-scrolled-bg: rgba(12, 10, 10, 0.92);
    --header-scrolled-fg: #f4efec;
  }
}
```

## 8. 3D Model (.glb) Scroll-Driven Lazy Hydration, Frameless Stage & Zero Runtime Deprecations
- Always source `primary_glb_path` from `@yamanaka` (verified watertight `.glb`, clean UV/normal maps, `<= 15MB`), rendered frameless and transparent inside full-width hero stages (no card box, border, opaque canvas background, or white panel; alpha transparent WebGLRenderer).
- Ban deprecated `THREE.Clock` and removed `THREE.PCFSoftShadowMap` across all runtimes (never use R3F `state.clock` or bare `<Canvas shadows>` on `three@0.187+`); use `THREE.Timer` or `requestAnimationFrame` delta timing + `THREE.PCFShadowMap`, set `<html data-scroll-behavior="smooth">` whenever CSS enables `scroll-behavior: smooth`, and enforce `touch-action: none` on drag/`@use-gesture` canvas targets.
- Lazy-import `three` (`0.187.0`, plus `GLTFLoader` / `DRACOLoader`) with a frameless static high-resolution poster fallback (`loading="eager"`) when `prefers-reduced-motion` is `reduce` or WebGL is unavailable; dispose renderer/geometry/materials deterministically on unmount.

## 9. Cross-Framework Implementation Matrix (Next.js / Nuxt / SvelteKit / Angular)
| Feature | Next.js (`16.5.0`) | Nuxt (`4.7.1`) | SvelteKit (`5.60.2` / `3.5.0`) | Angular (`22.3.2`) |
|---|---|---|---|---|
| Page Transition (`1000ms`) | `app/template.tsx` (`motion/react`) | `nuxt.config.ts` `app.pageTransition` | `onNavigate` (`document.startViewTransition` + curtain) | Router `withViewTransitions` / `@if` overlay signal |
| 4xx / 5xx Custom Pages | `app/not-found.tsx`, `app/error.tsx`, `app/global-error.tsx` | Root `error.vue` (branch on `error.statusCode`) | `src/routes/+error.svelte` (`page.status`) | Dedicated `NotFoundComponent` (`404`) + `ServerErrorComponent` (`500`) |
| Frosted Bottom Dock | Mobile-only (`md:hidden` / `display:none` `>=768px`) fixed frosted dock (`data-bottom-dock`, `44px+`, `pb-20`, zero hamburger/drawer) | Mobile-only `<BottomDockNav />` (`display:none` `>=768px`, zero hamburger) | Mobile-only `<BottomDockNav />` rune component | Mobile-only `BottomDockComponent` (`@media (min-width: 768px) { display: none; }`) |
| Icon Library | `@phosphor-icons/react` | `@phosphor-icons/vue` (no `lucide-vue-next`) | `@phosphor-icons/svelte` (no `lucide-svelte`) | `@phosphor-icons/web` / SVG (no `lucide-angular`) |
| Light/Dark/System Toggle | Rendered `data-theme-toggle` button cycling `light \| dark \| system` -> `[data-theme]` + `localStorage` | Rendered `data-theme-toggle` + `useHead` inline script | `$state` rune `data-theme-toggle` + `app.html` script | Signal `data-theme-toggle` + `index.html` script |

## 10. Surface Opt-Out (Landing Page, Application, Docs)

The full 6-gate contract applies to landing pages. It does not apply to every UI.

### 10.1 Surface kinds
- `marketing`: landing pages and storefronts. All 7 gates block.
- `application`: dashboards, admin consoles, and settings screens. `carousel`, `bottom_dock`, and `theme_toggle` become advisories.
- `docs`: documentation sites. Only `nav` and `placeholder` block.

### 10.2 Resolution order
First match wins:
1. Environment variable `KONOHA_UI_SURFACE`.
2. Source directive `konoha-ui-surface: <kind>`.
3. `package.json` field `konoha.ui.surface`.
4. Docs-site dependency detection.
5. Route path heuristic.
6. Default `marketing`.

### 10.3 Opt-out paths
- `ProjectUiAuditOptions.optOut: true` makes every gate advisory.
- Source directive `konoha-ui-opt-out:` does the same for the scanned files.
- Environment variable `KONOHA_UI_SURFACE` only changes the surface. It is not an opt-out.

### 10.4 Rules
- A skipped or waived gate is recorded in `advisories`. It is never dropped silently.
- Do not opt out to hide a real defect. Fix the gate first.
- Record the surface and the opt-out reason in the delivery report.

## 10b. Pre-Delivery Quality & Zero-Waste Gate
Before marking any UI build ready for sign-off:
1. Verify fresh standalone `package.json` with zero deprecated adapters and `pnpm audit --audit-level=high` returning `0` vulnerabilities.
2. Run typecheck, framework check (`svelte-check`, `nuxt typecheck`, `tsc --noEmit`, `ng build`), lint, and production build with `0` errors and `0` warnings.
3. Run Playwright visual and interactive inspection at `1440x900`, `768x1024`, and `375x812` across `light`, `dark`, and `system` modes, verifying hero composition or carousel navigation, docking bottom bar, scroll-driven `.glb` / poster fallback, `1000ms` route transitions, and distinct `404`/`500` error renders.
4. Run `rtk npx aislop scan --changes` for `100/100` score (manual fixes only), and preserve `Build by konoha` signature.
