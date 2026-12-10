---
name: jonin-skill/reference-style-design
description: Default Artistic/Cinematic Reference Style Design (Gluck + Aurem measured baseline), 20+ seeded font pool, 4-color gradient system, 3-theme zero-FOUC switcher, surface opt-out, 3-agent collaboration, and 17 cross-framework standards.
---

# Jonin Reference Style Design System (Gluck + Aurem Baseline)

Author a project-tailored **Reference Style Board** anchored in this measured visual architecture **before writing any application code from scratch**.

## 1. Layout Rhythm & Asymmetric Bento Architecture
- **Container & Section Breathing Room**: `1300px` max-width centered container (`padding-inline: clamp(1.25rem, 3vw, 2.5rem)`) paired with generous `160px-200px` (`clamp(10rem, 14vw, 12.5rem)`) vertical chapter rhythm.
- **3-Column Bento / Masonry Matrix**: `333x303px` base module cells with featured `665x635px` (`2x2` span) focal showcases; clean 2-col tablet (`768px`) and single-col fluid (`375px`) collapse without horizontal overflow.
- **Negative Space Discipline**: Generous quiet fields around typography and 3D/artwork viewports; crisp `1px` hairline dividers (`var(--glass-border)`).

## 2. Editorial Display Typography & 20+ Font Pool
- **Display Scale**: `120px / 90px / 60px` (`clamp(3.25rem, 8vw, 7.5rem)`), tight line-height (`1.04-1.08`), aggressive editorial tracking (`-4px` to `-6px`).
- **Body Scale**: `16px / 26px` (`1rem`, `1.625` line-height) for crisp long-form clarity.
- **Anti-Monoculture Rule**: NEVER lock builds to 1 default typeface. Pick a display + body pairing per build from the `20+` font pool in `src/mcp/build_spec_common.ts` (`CURATED_FONT_POOL`). The pick is seeded from the project name (`createSeededRandom`, mulberry32 over an FNV hash), so one project always gets the same pairing and two projects still differ:
  - `Syne` + `Plus Jakarta Sans`, `Cormorant Garamond` + `Inter Variable`, `Instrument Serif` + `DM Sans`, `Clash Display` + `Satoshi`, `Space Grotesk` + `Geist`, `Fraunces` + `Manrope`, `Playfair Display` + `Work Sans`, `Bodoni Moda` + `Figtree`, `Boska` + `Outfit`, `Unbounded` + `Karla`, `Cabinet Grotesk` + `Switzer`, `Bricolage Grotesque` + `Onest`, `Newsreader` + `Sora`, `Young Serif` + `Be Vietnam Pro`, `Gloock` + `Archivo`, `Erode` + `Sentient`, `Cinzel` + `Lato`, `Libre Baskerville` + `Public Sans`, `Bebas Neue` + `Rubik`, `Oswald` + `Source Sans 3`, `DM Serif Display` + `Plus Jakarta Sans`, `Prata` + `Albert Sans`.

## 3. Creative Direction, 4-Stop Analogous OKLCH Palette & Single-Layer Glassmorphism
- **Creative Direction**: Be as creative, bold, and unexpected as possible in layout, motion, interaction, and visual effects tailored to the brief; reject SaaS/AI template defaults, with no restrictions on effect types, choreography, or composition beyond the technical, color, and glass guardrails.
- **Tinted Non-`#fff`/`#000` Foundation & 4-Stop Analogous OKLCH Palette**: Define canonical tokens `--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur` (`20px` light, `24px` dark), and `--glass-highlight` ONCE per mode, aliasing `--grad-1: var(--g1)`..`--grad-4: var(--g4)`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas: var(--bg)`, `--text-primary: var(--text)`, `--bg-glass: var(--glass-bg)`, and `--border-hairline: var(--glass-border)` without duplication. Keep `--g1..--g4` in one analogous OKLCH hue family across both light and dark modes (chroma `<= 0.13` light / `<= 0.10` dark, monotonic lightness steps `>= 0.12` gap, tinted non-`#fff`/`#000` `--bg`). Never use `background-blend-mode: screen` washout, flat single-color, or 2-stop stock shells.
- **Single-Layer Glassmorphism Across Surfaces (Zero Glass-on-Glass)**: Enforce one blur radius system-wide (`backdrop-filter: blur(var(--glass-blur)) saturate(180%)` — `20px` light / `24px` dark, never varied per card), translucent `--glass-bg` derived from `--bg`/`--g1` via `color-mix(in oklch, ...)` (never pure white/black `rgba`), consistent `1px` `--glass-border`, `inset 0 1px 0` `--glass-highlight`, `@supports not (backdrop-filter: blur(1px))` solid fallback, real tonal variation behind glass, **no colored glow / no neon outline**, and **NO glass stacked on glass**. Verify WCAG AA text contrast (`>= 4.5:1` / `>= 3:1` large) against the worst-case gradient stop behind each card in both modes. Ban plain opaque `bg-white` cards and ad-hoc corner tints.
  ```css
  body {
    background-color: var(--bg);
    background-image: var(--grad-ambient);
    color: var(--text);
  }
  .artistic-glass {
    background: linear-gradient(145deg, var(--glass-bg), color-mix(in oklch, var(--bg) 62%, transparent));
    backdrop-filter: blur(var(--glass-blur)) saturate(180%);
    -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%);
    border: 1px solid var(--glass-border);
    box-shadow: var(--glass-highlight);
    border-radius: 22px;
  }
  @supports not (backdrop-filter: blur(1px)) {
    .artistic-glass {
      background: color-mix(in oklch, var(--bg) 92%, var(--g1));
    }
  }
  ```
- **3 Theme Modes & Scrolled-Header Contrast (`light`, `dark`, `system`)**: Zero-FOUC inline `<head>` script resolves `localStorage.getItem('konoha-theme') || 'system'` + `window.matchMedia('(prefers-color-scheme: dark)')` before first paint. Sticky/scrolled headers must bind explicit contrast-checked `--header-scrolled-bg` and `--header-scrolled-fg` tokens (`>= 4.5:1` on text, links, buttons across `light`, `dark`, and `system`; never inherit un-checked tokens).

## 4. JS-Driven Motion, First-Class Three.js, Full-Width Hero & Mobile-Only Dock
- **Banned Hues & Color Combinations Across All 4 Frameworks**: Strictly prohibit hues `255°–355°` and `234°–255°` (`purple`, `violet`, `indigo`, `magenta`, `fuchsia`, `orchid`, `hot pink`, `lavender`, `lilac`, `periwinkle`, `royal blue`), neon cyan (`185°–215°`, chroma `> 0.14`), electric lime, default SaaS blue (`#3B82F6` & neighbors), and banned combos (`orange->pink`, `teal->purple`, `cyan->magenta`, complementary pairs) in CSS tokens, Tailwind utilities, SVG fills, and Three.js shaders/materials across Next.js, SvelteKit, Nuxt, and Angular.
- **Timing Curve, Drag Touch Safety & Hover**: Expo-out / spring physics across `200ms / 400ms / 600ms / 1000ms` tiers with smooth `scale(1.07)` GPU-composited image/card hover. Apply `touch-action: none` on every `@use-gesture` or drag target so runtime gesture warnings never fire.
- **JS-Driven Choreography Across ALL 5 Surface Categories (NEVER CSS-Only)**: Every animation and visual effect MUST be driven by JS (`motion/react` on Next.js, `svelte/motion` + `motion` on SvelteKit, `motion-v` + `motion` on Nuxt, `motion` JS API + Signals on Angular, Web Animations API, `requestAnimationFrame`, Canvas, WebGL/Three.js, or SVG scripting; CSS is supporting only) and read palette values from CSS variable tokens (`getComputedStyle` or `var(--...)`) — NEVER hardcode colors in JS, with `@media (prefers-reduced-motion: reduce)` guards:
  1. **Cards** (`product`, `feature`, `bento`, `metric`, `content` — single-layer glass, never stacked): spring entrance/reveal, hover tilt/elevation, tap feedback.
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
2. **Seeded 4-Stop Analogous OKLCH Palette (`--g1..--g4`)**: Record exact light/dark `--bg`, `--text`, `--g1..--g4`, `--glass-bg`, `--glass-border`, `--glass-blur`, `--glass-highlight`, and computed WCAG AA contrast ratios (`>= 4.5:1`) against the worst-case gradient stop. The pick is seeded from the project name, so a rerun of the same build reproduces the same palette.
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
Define canonical tokens `--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur` (`20px` light, `24px` dark), and `--glass-highlight` ONCE per mode (tinted non-`#fff`/`#000` `--bg`, warm amber/terracotta/ochre analogous OKLCH stops with chroma `<= 0.13` light / `<= 0.10` dark and monotonic lightness steps `>= 0.12`), with clean aliases (`--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas`, `--text-primary`, `--bg-glass`, `--border-hairline`) and zero duplication:
```css
:root, [data-theme="light"] {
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
  --fg-primary: var(--text);
  --fg-muted: color-mix(in oklch, var(--text) 68%, var(--bg));
  --bg-glass: var(--glass-bg);
  --border-hairline: var(--glass-border);
  --glass-specular: var(--glass-highlight);
  --grad-1: var(--g1);
  --grad-2: var(--g2);
  --grad-3: var(--g3);
  --grad-4: var(--g4);
  --grad-mesh: linear-gradient(135deg, var(--grad-1) 0%, var(--grad-2) 34%, var(--grad-3) 68%, var(--grad-4) 100%);
  --grad-ambient: radial-gradient(circle at 14% 18%, color-mix(in oklch, var(--grad-1) 20%, transparent) 0%, transparent 48%), radial-gradient(circle at 86% 16%, color-mix(in oklch, var(--grad-2) 18%, transparent) 0%, transparent 46%), radial-gradient(circle at 78% 82%, color-mix(in oklch, var(--grad-3) 16%, transparent) 0%, transparent 52%), radial-gradient(circle at 18% 84%, color-mix(in oklch, var(--grad-4) 18%, transparent) 0%, transparent 50%);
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
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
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
}
```

## 8. First-Class Three.js / WebGL, `.glb` Scroll-Driven Lazy Hydration & Zero Runtime Deprecations
- Three.js (`three`, `@react-three/fiber`, `@tresjs/core`, `@threlte/core`, `angular-three`) + WebGL + Canvas are FIRST-CLASS supported across Next.js, Nuxt, SvelteKit, and Angular. Mount and clean up inside each framework's idiomatic lifecycle (`useEffect`, `onMounted`/`onBeforeUnmount`, `onMount`/`$effect`, `afterNextRender` + `NgZone.runOutsideAngular()` + `DestroyRef`), and read colors from CSS variables via `getComputedStyle(document.documentElement)` (NEVER hardcode hex/RGB colors in JS or shader strings).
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
