---
name: jonin-skill
description: SOPs and router for UI development, Reference Style Design, 3-agent orchestration, and 3D experiences across 4 frameworks.
tags: [jonin, frontend, ui, design-system, reference-style-design, nextjs, sveltekit, nuxt, angular, taste-skill, 3d-web]
---

# Jonin: Artistic & Cinematic Frontend Builder

## 3-Agent Pipeline (`@jonin` + `@chunin` + `@yamanaka`)
Invoke for web apps, dashboards, design systems, Motion, and `.glb`/3D on **Next.js** `16.5+`, **SvelteKit** `2/3` (Svelte `5.60+`), **Nuxt** `4.7+`, **Angular** `22+` Signals. Skip for backend (`@anbu`), recon (`@genin`), docs (`@tokubetsu-jonin`).
1. **`@chunin`**: Verify stable npm (`three@0.187.0`, `motion@15.0.1`, `gsap@3.15.1`, `@phosphor-icons/*`) & Playwright REA refs.
2. **`@yamanaka`**: Deliver 1 watertight scroll-driven `.glb` + poster fallback (`primary_glb_path`).
3. **`@jonin`**: Author Reference Style Board (`jonin-skill/reference-style-design`) + 9-field brief; standalone `package.json` (`<=700L/file`).

## Core UI Contract (Marketing vs Application Surfaces)
1. **Creative Direction, OKLCH & Glass**: Bold/unexpected per brief (no SaaS/AI defaults). `1300px` container, `3-col` bento (`333x303`/`665x635`), 20+ font pool. Emit `--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur` (`20px` light/`24px` dark), `--glass-highlight` ONCE/mode + aliases (`--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas`, `--text-primary`, `--bg-glass`, `--border-hairline`). 4-stop analogous OKLCH (same hue light/dark, `C<=0.13` light/`<=0.10` dark, `L` step `>=0.12`, tinted non-`#fff`/`#000` `--bg`). Ban `234°-355°` (purple/violet/indigo/fuchsia/magenta/lavender/lilac/orchid/periwinkle/royal blue/hot pink), neon cyan (`185°-215°`,`C>0.14`), electric lime, `#3B82F6`, `orange->pink`/`teal->purple`/`cyan->magenta`/complementary pairs, `background-blend-mode: screen`. Surfaces: `blur(var(--glass-blur)) saturate(180%)`, `color-mix(in oklch,...)` `--glass-bg`, `1px` `--glass-border`, `inset 0 1px 0` `--glass-highlight`, `@supports not (backdrop-filter: blur(1px))` fallback, tonal backdrop, `>=4.5:1` contrast vs worst-case stop; **NO glass on glass**, **no colored glow/neon outline**.
2. **Theme Toggle**: `data-theme-toggle` (`'light'|'dark'|'system'`, `localStorage`, `matchMedia`, `:root,[data-theme="light"]`, `[data-theme="dark"]`, `@media (prefers-color-scheme: dark)`, 0-FOUC `<head>`, `--header-scrolled-bg`/`--header-scrolled-fg`).
3. **JS Motion & First-Class Three.js**: Animations/effects MUST be JS-driven (never CSS-only): `motion/react`, `svelte/motion`+`motion`, `motion-v`+`motion`, `motion` JS+Signals, WAAPI, RAF, Canvas/SVG, plus FIRST-CLASS Three.js (`three`, `@react-three/fiber`, `@threlte/core`, `@tresjs/core`, `angular-three`) across all 4 frameworks using mount/cleanup lifecycles & `getComputedStyle(...)` CSS tokens (never hardcode colors in JS). `w-full` hero (`<img>` or frameless 3D), `hero_layout_pattern` (`>=4` slides `aria-roledescription="carousel"`, `perspective: 1200px`, `ArrowLeft`/`ArrowRight`, `3400ms`), `14px-16px` nav, `data-bottom-dock` (`md:hidden`, `pb-20`, zero drawer/oversized full-screen display-font menu overlays), `1000ms cubic-bezier(.63,0,.22,1)`.
4. **Hygiene & Gate**: Custom `404`/`5xx`, Phosphor icons (no `lucide-*`, 0 emojis), `THREE.Timer` + `THREE.PCFShadowMap` (ban `THREE.Clock`/`PCFSoftShadowMap`), `touch-action: none`, `<html data-scroll-behavior="smooth">`, `Build by konoha`, `konoha dev`, `pnpm audit` (`0` CVEs), `rtk npx aislop scan --changes` (`100/100`), `0` errors/warnings.

Surfaces: `marketing` blocks all gates; `application` waives hero/`theme_toggle`/`bottom_dock`; `docs` blocks `no_purple`/`nav`/`placeholder`.

## Reference Router (`konoha.get_skill("<ref>")` on demand; never bulk-load)
| Topic | Reference |
|---|---|
| Reference style board & UI contract | `jonin-skill/reference-style-design` |
| 9-field brief & Anti-Template Gate | `jonin-skill/design-brief-rubric` |
| Build directives & cross-fw scripts | `jonin-skill/build-directives-manifest` |
| Taste-Skill anti-slop & typography | `jonin-skill/taste-skill-frontend-expert` |
| Design systems & semantic tokens | `jonin-skill/design-system-architect` |
| UX research, IA, flows, usability & AI UX | `jonin-skill/ux-designer-workflow` |
| All 38 framework UI/code/a11y refs | `jonin-skill/index-frameworks` |
| Motion, SVG, WebGL/GLSL & 3D (11) | `jonin-skill/index-motion-3d` |
| 3D floating-island virtual office | `threlte-3d-virtual-office` |
| Concise ADHD action output | `jonin-skill/i-have-adhd` |
