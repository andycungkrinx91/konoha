# Jonin Build Directives Manifest

This manifest is required by `build_from_text` and `build_from_source` for Angular, Next.js, Nuxt, and SvelteKit.


## Architecture: Dynamic Context-Driven Composition + Taste-Skill Enrichment

All web application builds execute in two complementary layers:

1. **Layer 1: First-Pass Blocking UI Contract (All 4 Frameworks)**:
   - **4-Gradient Color System & Global Purple Ban (`--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`)**: Always emit concrete `--grad-1..--grad-4` custom properties (4 distinct non-purple colors) + `--grad-mesh` + `--grad-ambient` in root CSS on first pass and apply `var(--grad-*)` across ambient canvas, hero/banner glow, card sheen/accents, and active nav pills (ban `background-blend-mode: screen` washout, flat single-color, 2-stop stock shells, and ALL purple/violet/indigo/fuchsia/magenta colors/hexes/classes).
   - **Uniform Glassmorphism Across ALL Surfaces**: Enforce identical frosted glass (`--bg-glass` translucent `rgba`, `backdrop-filter: blur(18px) saturate(180%)`, consistent `1px` `--border-hairline`, specular `inset 0 1px 0` `--glass-specular`, `>= 4.5:1` contrast) across **every card (`product`, `feature`, `bento`, `metric`, `content` and nested/inner cards), banners, carousels/controls, desktop nav/popovers/menus, and mobile dock** — ban plain white/opaque cards (`bg-white`, `bg-[var(--bg-surface)]`) and ad-hoc corner tints.
   - **Full-Width Photographic Hero Banner (`<img>`), Creative `hero_layout_pattern` & Frameless 3D**: Seed `design_tokens.hero_layout_pattern` across full-width edge-to-edge compositions (`w-full`, zero `max-width`/inset/boxed/rounded card wrapper) with real photographic `<img>` / `<picture>` media (`object-cover`; ban boxed SVG placeholders) and frameless transparent 3D (no box, border, opaque bg, or white panel). When `cinematic-3d-carousel` / multi-slide hero is used, enforce `aria-roledescription="carousel"`, minimum `4` slides, `perspective: 1200px`, prev/next/dots/`ArrowLeft`/`ArrowRight`, swipe, pause, `3400ms`, Motion slide transitions, and reduced-motion guard.
   - **Full Framer Motion Choreography Across ALL 5 Surface Categories (NOT CSS Effects Alone), Touch Safety & Runtime Hygiene**: Never use CSS-only `:hover` or `transition:` alone. Enforce framework-native Motion (`motion/react` on Next.js, `svelte/motion` + `motion` on SvelteKit, `motion-v` + `motion` on Nuxt, `motion` JS API + Signals on Angular) across all 5 surfaces: **(1) all cards** (spring reveal, hover tilt/elevation, tap), **(2) banners** (`w-full` + stagger + scroll parallax), **(3) carousels** (`AnimatePresence`/spring slides), **(4) scroll effects** (`useScroll`/`useTransform`/`whileInView`/`scroll()`/`inView()`/`IntersectionObserver` + progress bar — mandatory, never skippable), and **(5) menu/dock effects** (`layoutId`/spring active-pill glide, popover/dock magnification, `--header-scrolled-bg`/`--header-scrolled-fg`). Require `touch-action: none` on `@use-gesture`/drag targets, **ban `THREE.Clock`, `PCFSoftShadowMap`, and bare `<Canvas shadows>`** (use `THREE.Timer` or RAF delta + `THREE.PCFShadowMap`), set `<html data-scroll-behavior="smooth">` when CSS enables smooth scroll, and require zero console/browser/build warnings.
   - **Seeded Desktop Nav + Mobile-Only Bottom Dock (Zero Hamburger)**: Select `design_tokens.desktop_nav_pattern` across `>= 3` valid compact frosted-glass patterns (`14px-16px`, `>= 44x44px` targets, Tab/Escape safe, zero duplicate nav DOM; ban full-screen `>= 24px` overlays). On mobile (`< 768px`), render ONLY `data-bottom-dock` (`md:hidden` / `display: none` at `>= 768px` so never visible on desktop, `position: fixed`, `pb-20` + `env(safe-area-inset-bottom)`); strictly ban hamburger toggles, mobile drawers, or slide-out menus.
   - **3-Theme Mode & Scrolled-Header Contrast**: Render `data-theme-toggle` (`light` | `dark` | `system`, `localStorage`, zero-FOUC) and enforce explicit scrolled/sticky header background + foreground tokens (`--header-scrolled-bg`, `--header-scrolled-fg`) contrast-checked at `>= 4.5:1` in all 3 modes (text, links, buttons).
   - **Framework Standard & Signature**: Strictly **Next.js 16.3+ App Router (React 19, Tailwind v4)**, **SvelteKit 2 (Svelte 5 Runes + scoped `<style>`)**, **Nuxt 4.3 (Vue 3.5)**, or **Angular 20+ Signals (hand-written SCSS)**, with `<meta name="generator" content="Build by konoha">` and visible `<footer>Build by konoha</footer>`.

2. **Layer 2: Taste-Skill Enrichment (Polish, Motion & Anti-Slop)**:
   - **Motion & Sensory Dynamics**: Motion v12+ spring physics, 3D card tilt (`perspective(1200px)`), dynamic hover sheen, `hover:-translate-y-1`, and tactile `active:scale-[0.98]`.
   - **Prettifier & Editorial Typography**: Distinctive fonts (Geist, Cabinet Grotesk, Clash Display), tight tracking, scale contrast (`text-5xl`-`text-7xl` vs micro badges), cinematic section spacing (`py-24`, `py-32`, `py-48`), and 12-column asymmetric bento layouts.
   - **Anti-Slop Discipline**: Zero emojis in UI (Phosphor vector icons only — never Lucide), viewport-safe `min-h-[100dvh]`, accessible mobile navigation, and leaf-component client isolation (`'use client'` strictly on micro-interactions).

## Shared requirements

- Use `pnpm` exclusively. Do not use `npm`, `yarn`, or standalone `npx`.
- Use framework-native routing; never use hash routing or a fake `activePage` router.
- Implement the brief's chosen theme strategy as semantic CSS variables (single or dual theme).
- Add bounded 3D perspective interactions, spring-driven entrance motion, glass surfaces, and responsive behavior without harming readability.
- Respect `prefers-reduced-motion`; disable tilt/parallax and use opacity-only transitions when requested.
- Clean up event listeners, timers, animation frames, and observers on component teardown.
- Add `pnpm run lint` and `pnpm run build`; SvelteKit also requires `pnpm run check`.
- Completion requires zero errors and zero warnings from all configured validation commands.

## Mandatory package.json Scripts Invariant

Every project built from text or source across all 4 frameworks MUST define working scripts in `package.json` for all canonical lifecycle phases:

| Framework | `pnpm dev` | `pnpm build` | `pnpm start` | `pnpm lint` | `pnpm check` (if applicable) |
|---|---|---|---|---|---|
| **Next.js** | `next dev` | `next build` | `next start` | `next lint` | N/A |
| **SvelteKit** | `vite dev` | `vite build` | `vite preview` | `prettier --check . && eslint .` | `svelte-kit sync && svelte-check --tsconfig ./tsconfig.json` |
| **Nuxt** | `nuxt dev` | `nuxt build` | `nuxt preview` | `eslint .` | N/A |
| **Angular** | `ng serve` | `ng build` | `ng serve` | `ng lint` | N/A |

Running `pnpm lint`, `pnpm build`, and `pnpm start` must all be fully operational with 0 errors.

## Framework routing

| Framework | Required routing | Required validation |
|---|---|---|
| Angular | Standalone Angular Router with `app.routes.ts` | `pnpm run lint && pnpm run build` |
| Next.js | App Router under `app/` | `pnpm run lint && pnpm run build` |
| Nuxt 4.3 | File-based `app/pages/` and `app/layouts/` | `pnpm run lint && pnpm run build` |
| SvelteKit | File-based `src/routes/` | `pnpm run lint && pnpm run check && pnpm run build` |

## Build-mode boundary (Three Independent Creation Modes)

1. **Build from Image (`build_from_source` with image mockups)**: Preserves exact source composition, spatial hierarchy, lighting, materials, depth layers, typography, color tokens, and interactive states; adds only non-structural, reduced-motion-safe polish. Do not inject unrequested carousels, dialogs, or theme switchers absent from the mockup.
2. **Build from Text (`build_from_text`)**: Begins with mandatory online reference research (`konoha.web_search` / Playwright) inspired by **Framer, Linear, Lusion, Igloo, Darkstar, Unseen, Monolith, Diagram, Raycast, and Spline** to synthesize an original creative direction, brief-derived token system, and 3D motion-art language before coding.
3. **Build from Source Website (`build_from_source` with live URL or multi-file source)**: Performs multi-route browser inspection (routes, subpages, navigation flows, interactive states, responsive breakpoints, scroll/hover choreography, design tokens) and reconstructs the application cleanly in **Next.js, Nuxt, SvelteKit, or Angular**.


## Route & Page Composition (Brief-Derived)

Route composition is derived from the design brief's `information_architecture`. There is no fixed archetype list.

- Every route must map to a named user objective from the brief; delete routes that do not.
- Single-page flowing narratives, multi-route applications, and hybrid structures are all valid.
- Commerce routes (`/catalog`, `/cart`, `/checkout`, product detail) exist **only when the brief states commerce requirements**.
- Pagination, filtering, and sorting appear only where the content volume and objectives demand them.

## Content Standards

1. **Iconography Standard**:
   - Strictly use Phosphor Icons (`@phosphor-icons/react` for Next.js, `@phosphor-icons/web` for SvelteKit/Nuxt/Angular CSS-class icons, `@phosphor-icons/vue` for Nuxt component icons) or hand-exported inline SVG icon components. NEVER install or import any Lucide package (`lucide-react`, `lucide-svelte`, `lucide-vue-next`, `lucide-angular`) — Lucide is a named AI-scaffold fingerprint (PLAN_HUMAN_BUILT.md).
   - NEVER use emojis as icons. Wrap icons in styled, rounded glassmorphic containers with subtle borders and hover micro-animations.

2. **Branding & Favicon Standard**:
   - Generate dynamic vector emblem / SVG logos for headers and framework-native `icon.svg` / `favicon.svg` for sharp browser tab icons.

## Critical Layout & UI Architecture Rules

1. **Dynamic Hero Composition (Astra/Fable Standard)**:
   - Compose edge-to-edge or editorial split-screen hero stages (`min-h-[100dvh]`) tailored to the product domain.
   - When a visual showcase or carousel is appropriate for the domain, support GPU 3D perspective (`perspective: 1200px`), smooth spring transitions, and accessible controls.

2. **Left-Aligned Brand Identity (when a horizontal header exists)**:
   - Position the brand emblem and typography on the left of the header (`flex items-center justify-between`).
   - Provide clear desktop navigation and touch-safe (`>= 44px`) mobile navigation that is discoverable and labeled.

3. **Mobile Navigation**:
   - Desktop uses seeded `desktop_nav_pattern` (`floating-frosted-capsule`, `split-command-pill`, `compact-side-rail`, `editorial-popover-bar`); mobile (`< 768px`) renders ONLY `data-bottom-dock` (`md:hidden` / `display: none` at `>= 768px`, never desktop-visible, `pb-20` + `env(safe-area-inset-bottom)` clearance, zero hamburger/drawer).

4. **File Writing & Tool Safety Guardrail**:
   - NEVER provide `ArtifactMetadata` in `write_to_file` when writing or editing project code files outside the artifact directory (`<appDataDir>/brain/<conversation-id>/`).
   - For project files, use `replace_file_content` or `run_command` with bash/heredoc to avoid `is not a valid artifact path` errors.


### 3. Header & Brand Logo Standard (Display Block & Zero Navigation Duplication)
- Header element MUST use `display: block; width: 100%;` (`block sticky top-0 z-[900] w-full`).
- **Zero Duplication Rule**: Primary desktop links and mobile `data-bottom-dock` must never duplicate nav DOM on the same viewport (`hidden md:flex` desktop nav vs `md:hidden` / `display: none >= 768px` mobile dock).


## Mandatory Package Manager & Modern Versioning Standards

1. **Strict `pnpm` Only**:
   - ALL dependency installations, script executions, and validation commands MUST use `pnpm` (`pnpm install`, `pnpm run build`, `pnpm dev`, `pnpm add <pkg>`).
   - NEVER use `npm` or `yarn`.

2. **Current Stable Framework Policy (verified 2026-08-27)**:
   - Resolve package versions from official release pages and the pnpm registry immediately before scaffolding; never treat this document as a permanent `latest` pin.
   - Tested stable baselines: **Next.js 16.3 + React 19**, **SvelteKit 2 stable + Svelte 5** (SvelteKit 3 is release-candidate and must not be selected unless explicitly requested), **Nuxt 4.3 + Vue 3.5**, and **Angular 20+** with standalone components and Signals.
   - Use the framework's mandated styling approach (fully custom-themed Tailwind v4 for Next.js, scoped `<style>` blocks for SvelteKit, hand-written theme for Nuxt, SCSS for Angular) and the framework-specific Phosphor Icons package (`@phosphor-icons/react` / `@phosphor-icons/web` / `@phosphor-icons/vue`) — never a Lucide package. Commit the generated `pnpm-lock.yaml`, run `pnpm audit --audit-level=high`, and run every framework validation command before completion.


### Pre-Scaffolding CVE & Security Verification Protocol (CRITICAL)
- **Vulnerability & CVE Pre-Flight Check**: Prior to scaffolding dependencies, ensure that all selected package versions are current and free from known CVEs, malicious supply-chain packages, or high/critical security advisories.
- **Audit Verification on First Init**: Run `pnpm audit --audit-level=high` after install and require zero high or critical advisories.
- **Real-Time Dev & Live Preview**: Launch `konoha dev` or `rtk pnpm dev` to auto-open and verify rendered UI across desktop and mobile viewports with zero console/page errors, zero AI slop (`rtk npx aislop scan --changes` = `100/100`), and zero build/lint/check errors.
- **Supply-Chain Integrity**: Never install deprecated, unmaintained, or wildcard dependency versions. Always specify pinned or exact caret versions matching modern security baselines.
