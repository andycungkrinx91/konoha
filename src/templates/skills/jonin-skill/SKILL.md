---
name: jonin-skill
description: SOPs and router for UI development, Reference Style Design, 3-agent orchestration, and 3D experiences across 4 frameworks.
tags: [jonin, frontend, ui, design-system, reference-style-design, nextjs, sveltekit, nuxt, angular, taste-skill, 3d-web]
---

# Jonin: Artistic & Cinematic Frontend Builder

## 3-Agent Pipeline (`@jonin` + `@chunin` + `@yamanaka`)
Invoke for web apps, landing pages, dashboards, design systems, Motion choreography, and interactive `.glb` 3D on **Next.js** (`16.5.0+`), **SvelteKit** (`3.5.0` / Svelte `5.60.2`), **Nuxt** (`4.7.1+`), **Angular** (`22.3.2` Signals). Skip for backend (`@anbu`), recon (`@genin`), docs (`@tokubetsu-jonin`).
1. **`@chunin`**: Verify stable npm versions (`three@0.187.0`, `motion@15.0.1`, `gsap@3.15.1`, `@phosphor-icons/*`) & Playwright REA refs before scaffolding.
2. **`@yamanaka`**: Deliver 1 watertight scroll-driven `.glb` + poster fallback (`primary_glb_path`).
3. **`@jonin`**: Author Reference Style Board (`jonin-skill/reference-style-design`) + 9-field brief first; build in standalone `package.json` (`<= 700L/file`).

## Core UI Contract (Marketing vs Application Surfaces)
1. **Palette & Full Glass**: `1300px` container, `3-col` bento (`333x303` / `665x635`), `#0c0a0a` ink, `#f4efec` bone, seeded 20+ font pool, `--grad-1..--grad-4` + `--grad-mesh` + `--grad-ambient` applied via `var(--grad-*)` on ambient/mesh/hero/card/active-pill surfaces (ban purple/violet/indigo/fuchsia and `background-blend-mode: screen` washout). All cards (including nested/inner cards), banners, carousels, desktop nav/popovers/menus, and mobile dock use `backdrop-filter: blur(18px) saturate(180%)`, translucent `rgba` `--bg-glass`, `1px` `--border-hairline`, `inset 0 1px 0` `--glass-specular`, `>=4.5:1` (ban plain white/`bg-[var(--bg-surface)]` cards and ad-hoc tints).
2. **Light/Dark/System Theme Toggle**: Working `data-theme-toggle` cycling `'light' | 'dark' | 'system'` via `localStorage`, `matchMedia('(prefers-color-scheme: dark)')`, CSS `:root, [data-theme="light"]`, `[data-theme="dark"]`, `@media (prefers-color-scheme: dark)`, 0-FOUC `<head>` script, `--header-scrolled-bg`/`--header-scrolled-fg`.
3. **Creative Hero Variety & 5-Surface Motion**: Full-width `w-full` hero (`object-cover` `<img>` or frameless transparent 3D; no box/SVG placeholder). Seed `hero_layout_pattern` (`asymmetric-editorial-split`, `spatial-stage-spotlight`, `kinetic-type-curtain`, `bento-mosaic-showcase`, or `cinematic-3d-carousel` >=4 slides `aria-roledescription="carousel"`, `perspective: 1200px`, `ArrowLeft`/`ArrowRight`, `3400ms`, Motion slides). Enforce Motion (`motion/react`, `svelte/motion`+`motion`, `motion-v`+`motion`, `motion` JS+Signals — never CSS-only) across ALL 5 surfaces: cards, banners, carousels, scroll (`useScroll`/`inView`/`scroll`/`IntersectionObserver`), and menus (`layoutId`/spring active pill, `14-16px` nav, mobile-only `data-bottom-dock` `md:hidden`, `pb-20`, zero drawer); `1000ms cubic-bezier(.63,0,.22,1)` transitions.
4. **Hygiene & Gate**: Custom `4xx/5xx` pages, Phosphor icons (no `lucide-*`, 0 emojis), `THREE.Timer` + `PCFShadowMap` (ban `THREE.Clock`/`PCFSoftShadowMap`), Next-only `<html data-scroll-behavior="smooth">`, `Build by konoha` meta/footer, `pnpm audit` (`0` CVEs), `rtk npx aislop scan --changes` (`100/100`), `0` errors/warnings.

Surfaces: `marketing` blocks all gates (`no_purple`, `grad_tokens`, `glassmorphism`, `framer_motion`, `carousel`/hero, `nav`, `theme_toggle`, `bottom_dock`, `placeholder`, `runtime_hygiene`); `application` makes hero, `theme_toggle`, `bottom_dock` advisory; `docs` blocks `no_purple`, `nav`, `placeholder`.

## Reference Router (`konoha.get_skill("<ref>")` on demand; never bulk-load)
| Topic | Reference |
|---|---|
| Reference style board & UI contract | `jonin-skill/reference-style-design` |
| 9-field brief & Anti-Template Gate | `jonin-skill/design-brief-rubric` |
| Build directives & cross-fw scripts | `jonin-skill/build-directives-manifest` |
| Taste-Skill anti-slop & typography | `jonin-skill/taste-skill-frontend-expert` |
| Design systems & semantic tokens | `jonin-skill/design-system-architect` |
| All 38 framework UI/code/a11y refs | `jonin-skill/index-frameworks` |
| Motion, SVG, WebGL/GLSL & 3D (11) | `jonin-skill/index-motion-3d` |
| 3D floating-island virtual office | `threlte-3d-virtual-office` |
| Concise ADHD action output | `jonin-skill/i-have-adhd` |
