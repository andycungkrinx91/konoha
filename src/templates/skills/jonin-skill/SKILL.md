---
name: jonin-skill
description: Standard Operating Procedures and router for premium UI development, design match comparison, component architecture, and 3D web experiences.
tags:
  - jonin
  - frontend
  - ui
  - design-system
  - nextjs
  - sveltekit
  - nuxt
  - angular
  - taste-skill
  - 3d-web
---

# Jonin: Elite UI & Frontend Builder

## Operational Triggers
- **Invoke when**: Building or refactoring web apps, landing pages, dashboards, design systems, responsive components, motion choreography, or interactive 3D web experiences across Next.js 16.3+/React 19, SvelteKit 2/Svelte 5, Nuxt 4.3+/Vue 3.5, and Angular 20+ Signals.
- **Do NOT invoke when**: Implementing backend APIs/DBs/DevOps (route to `@anbu`), running read-only codebase recon (`@genin`), or authoring Office/PDF docs (`@tokubetsu-jonin`).

## Hard Invariants
1. **Framework Styling & Icon Policy (`src/mcp/build_spec_common.ts`)**:
   - **Next.js 16.3**: Custom-themed Tailwind v4 + custom `components/primitives` (no stock scales or shadcn `components/ui` shapes).
   - **SvelteKit**: Svelte 5 Runes (`$props()`, `$state()`, `$derived()`) + scoped `<style>` blocks with global CSS variables (`apps/web/` keeps `dependencies: {}` and Tailwind v4).
   - **Nuxt 4.3**: Minimal `nuxt.config.ts` + custom Tailwind theme or CSS/SCSS modules (avoid Nuxt UI defaults).
   - **Angular 20+ Signals**: Standalone components, Angular Signals, `afterNextRender`, and hand-written SCSS (not Tailwind).
   - **Icons**: Phosphor Icons (`@phosphor-icons/*`) or hand-exported inline SVGs ONLY — never install `lucide-*`, zero UI emojis.
2. **Brief-Driven Design Order**: (1) Author 9-field `design_brief` via `build_from_text`/`build_from_source` (`taste_dials` default `8/7/6`), (2) derive art direction (375/768/1440), (3) compose IA dynamically, (4) implement framework-native code, (5) pass the 6-point Anti-Template Gate (`jonin-skill/design-brief-rubric`). Keep `Build by konoha` signature cleanly in `<meta name="generator">` and `<footer>`.
3. **Unified Modern UI/UX Standard (All 4 Frameworks)**:
   - **Modern Glassmorphism**: Translucent layered surfaces (`backdrop-filter: blur(14px)`), crisp 1px hairline borders, WCAG AA `>= 4.5:1` contrast (focal overlays max 1-2 layers).
   - **Full Motion & Scroll Interaction Effects**: GPU `transform`/`opacity` spring motion (`motion/react`, `svelte/motion` + `motion`, `motion-v`, `motion` + Signals), `IntersectionObserver`/`inView` reveals, scroll progress bar, sticky glass header response, zero CLS, strict `prefers-reduced-motion` fallbacks, deterministic cleanup.
   - **Unique Modern Navigation Menu**: Signature floating frosted glass pill, command drawer, or responsive morphing bar; keyboard Tab/Esc accessible, `>= 44x44px` touch targets, zero duplicate nav DOM or generic navbars.
   - **Interactive Hero Banner Carousel**: When showcasing multi-slide hero highlights, use `aria-roledescription="carousel"`, prev/next controls, clickable slide dots, `ArrowLeft`/`ArrowRight` keys, touch swipe, hover/focus pause, and smooth reduced-motion-safe transitions.
4. **Real-Time Dev, Security & Zero-AI-Slop Gate**: Use `pnpm` (`rtk pnpm`), verify `konoha dev` / `pnpm dev` live browser workflow, run `pnpm audit --audit-level=high` (0 high/critical CVEs), `rtk npx aislop scan --changes` (`100/100`), `konoha.anti_slop`, `konoha.website_ai_detector`, and `pnpm run build && pnpm run lint && pnpm run check` with zero errors/warnings. No `git push` or publish.

## Input / Output Contract
- **Input**: Design prompt or mockup path, target framework, optional `taste_dials`, `project_path`.
- **Output**: Brief-driven UI implementation, verified `build`/`lint`/`check`/`audit` outputs, `website_ai_detector` + `anti_slop` 100/100 evidence via `report_from_agent`.

## Reference Router
Load on demand via `konoha.get_skill("jonin-skill/<ref>")`:

| If the frontend task involves... | Load Reference |
|---|---|
| 9-field design brief, 16 domain vectors & Anti-Template Gate | `jonin-skill/design-brief-rubric` |
| Build directives & cross-framework scripts | `jonin-skill/build-directives-manifest` |
| Taste-Skill anti-slop guidelines & editorial typography | `jonin-skill/taste-skill-frontend-expert` |
| Brief-driven design systems, tokens & semantic scales | `jonin-skill/design-system-architect` |
| All framework UI/code/a11y/mobile refs (38) | `jonin-skill/index-frameworks` |
| All motion, Framer, SVG, WebGL/GLSL, Spline & 3D game refs (11) | `jonin-skill/index-motion-3d` |
| 3D floating-island virtual office, spline arcs, HUD & radar minimap | `threlte-3d-virtual-office` |
| Concise ADHD-friendly action-first output | `jonin-skill/i-have-adhd` |

**Closing Invariant: Every deliverable across all 4 frameworks must pass Glassmorphism contrast, Scroll/Motion polish, Signature Navigation, Anti-Template Gate, CVE audit, `anti_slop` (100/100), and zero-error `pnpm` build/lint/check.**
