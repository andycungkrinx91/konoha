# Jonin Build Directives Manifest

This manifest is required by `build_from_text` and `build_from_source` for Angular, Next.js, Nuxt, and SvelteKit.


## Architecture: Dynamic Context-Driven Composition + Taste-Skill Enrichment

All web application builds execute in two complementary layers:

1. **Layer 1: First-Pass Blocking UI Contract (All 4 Frameworks)**:
   - **Creative Direction**: Be as creative, bold, and unexpected as possible in layout, motion, interaction, and visual effects tailored to the brief; reject SaaS/AI template defaults with no restrictions on effect types, choreography, or composition beyond the technical, color, and glass guardrails.
   - **4-Stop Analogous OKLCH Palette & Banned Hues (`--g1..--g4` / `--grad-1..--grad-4`)**: Emit canonical tokens ONCE per mode (`--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur` `20px` light / `24px` dark, `--glass-highlight`) and alias `--grad-1: var(--g1)`..`--grad-4: var(--g4)`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas: var(--bg)`, `--text-primary: var(--text)`, `--bg-glass: var(--glass-bg)`, `--border-hairline: var(--glass-border)` cleanly without duplication. Use one analogous OKLCH hue family across light and dark modes (chroma `<= 0.13` light / `<= 0.10` dark, monotonic lightness step gap `>= 0.12`, tinted non-`#fff`/`#000` `--bg`). Strictly ban hues `255°–355°` and `234°–255°` (purple, violet, indigo, fuchsia, magenta, hot pink, lavender, lilac, orchid, periwinkle, royal blue), neon cyan (`185°–215°`, chroma `> 0.14`), electric lime, default SaaS blue (`#3B82F6` & neighbors), banned combos (`orange->pink`, `teal->purple`, `cyan->magenta`, complementary pairs), and `background-blend-mode: screen` washout.
   - **Single-Layer Glassmorphism Across Surfaces (Zero Glass-on-Glass)**: Use `--glass-blur` (`20px` light / `24px` dark — one blur radius system-wide, never varied per card) with `backdrop-filter: blur(var(--glass-blur)) saturate(180%)`, translucent `color-mix(in oklch, ...)` `--glass-bg` derived from `--bg`/`--g1` (never pure white/black `rgba`), consistent `1px` `--glass-border`, `inset 0 1px 0` `--glass-highlight`, `@supports not (backdrop-filter: blur(1px))` solid fallback, real tonal variation behind glass, and WCAG AA `>= 4.5:1` (`>= 3:1` large) against the worst-case gradient stop in both modes. Strictly enforce **NO glass stacked on glass** and **no colored glow / no neon outline**; ban plain opaque `bg-white` cards and ad-hoc corner tints.
   - **Full-Width Photographic Hero Banner (`<img>`), Creative `hero_layout_pattern` & First-Class Three.js**: Seed `design_tokens.hero_layout_pattern` across full-width edge-to-edge compositions (`w-full`, zero `max-width`/inset/boxed/rounded card wrapper) with real photographic `<img>` / `<picture>` media (`object-cover`; ban boxed SVG placeholders) and frameless transparent 3D (no box, border, opaque bg, or white panel). Three.js (`three`, `@react-three/fiber`, `@tresjs/core`, `@threlte/core`, `angular-three`) + WebGL + Canvas are FIRST-CLASS supported across Next.js, Nuxt, SvelteKit, and Angular using each framework's mount/cleanup lifecycle, `THREE.Timer` or RAF delta + `THREE.PCFShadowMap` (ban `THREE.Clock` and `PCFSoftShadowMap`), and CSS variable colors read via `getComputedStyle(...)` (never hardcode colors in JS). When `cinematic-3d-carousel` / multi-slide hero is used, enforce `aria-roledescription="carousel"`, minimum `4` slides, `perspective: 1200px`, prev/next/dots/`ArrowLeft`/`ArrowRight`, swipe, pause, `3400ms`, Motion slide transitions, and reduced-motion guard.
   - **JS-Driven Choreography Across ALL 5 Surface Categories (NEVER CSS-Only), Touch Safety & Runtime Hygiene**: Every animation and visual effect MUST be driven by JS (existing animation lib in `package.json`, `motion/react` on Next.js, `svelte/motion` + `motion` on SvelteKit, `motion-v` + `motion` on Nuxt, `motion` JS API + Signals on Angular, Web Animations API, `requestAnimationFrame`, Canvas, WebGL/Three.js, or SVG scripting; CSS is supporting only — never CSS-only `:hover` or `transition:` alone) across all 5 surfaces: **(1) cards** (spring reveal, hover tilt/elevation, tap), **(2) banners** (`w-full` + stagger + scroll parallax), **(3) carousels** (`AnimatePresence`/spring slides), **(4) scroll effects** (`useScroll`/`useTransform`/`whileInView`/`scroll()`/`inView()`/`IntersectionObserver` + progress bar — mandatory, never skippable), and **(5) menu/dock effects** (`layoutId`/spring active-pill glide, popover/dock magnification, `--header-scrolled-bg`/`--header-scrolled-fg`). Read palette values from CSS variable tokens (`getComputedStyle` or `var(--...)`) — NEVER hardcode colors in JS. Require `touch-action: none` on `@use-gesture`/drag targets, set `<html data-scroll-behavior="smooth">` when CSS enables smooth scroll, and enforce zero console errors, browser/build warnings, or deprecations.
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
