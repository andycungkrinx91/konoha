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
- **Invoke when**: Building or refactoring web apps, landing pages, dashboards, design systems, responsive components, motion choreography, or interactive 3D web experiences across Next.js 16.3+/React 19, SvelteKit 2/Svelte 5, Nuxt 4.3+/Vue 3.5, and Angular 20+.
- **Do NOT invoke when**: Implementing backend APIs/DBs/DevOps (route to `@anbu`), running read-only codebase recon (`@genin`), or authoring Office/PDF docs (`@tokubetsu-jonin`).

## Hard Invariants
1. **Framework Styling & Icon Policy (`src/mcp/build_spec_common.ts`)**:
   - **Next.js**: Custom-themed Tailwind v4 + custom `components/primitives` (no stock scales or shadcn `components/ui` shapes).
   - **SvelteKit**: Tailwind CSS v4 (`@tailwindcss/vite` + custom `@theme` tokens) and/or scoped `<style>` + global CSS variables sheet (avoid stock unstyled defaults; keep `apps/web/package.json` `dependencies: {}` when building Konoha Web UI).
   - **Nuxt**: Custom Tailwind theme or CSS/SCSS modules (avoid Nuxt UI defaults).
   - **Angular**: Hand-written SCSS (not Tailwind).
   - **Icons**: Phosphor Icons (`@phosphor-icons/*`) or inline SVGs ONLY — never install `lucide-*`.
2. **Brief-Driven Design Order**: (1) Author 9-field `design_brief` via `build_from_text`/`build_from_source` (with `taste_dials` default `8/7/6`), (2) derive one art direction (375/768/1440), (3) compose IA dynamically, (4) implement framework-native code, (5) pass the 6-point Anti-Template Gate (`jonin-skill/design-brief-rubric`). No unrequested commerce/SaaS pricing/testimonial walls.
3. **Motion, 3D & A11y Discipline**: Use framework-native motion/3D (React: `motion/react` + R3F; Vue: `motion-v` + TresJS; Svelte: `svelte/motion` + Threlte; Angular: `animate.enter/leave` + Signals + `angular-three` outside NgZone). Always use `min-h-[100dvh]` (never `h-screen`), transform/opacity-only animations, `focus-visible` rings, WCAG AA contrast, `prefers-reduced-motion` fallbacks, and deterministic GPU disposal.
4. **Two-Step Zero-AI-Slop & Package Policy**: Always use `pnpm` (never `npm`/`yarn`); zero secrets in client code; no `git push`/publish; pass `rtk npx aislop scan --changes`, `konoha.anti_slop`, `konoha.website_ai_detector`, and `pnpm run build && pnpm run lint && pnpm run check`.

## Input / Output Contract
- **Input**: Design prompt or mockup path, target framework, optional `taste_dials`, `project_path`.
- **Output**: Brief-driven UI implementation, verified build/lint/check outputs, `website_ai_detector` + `anti_slop` 100/100 evidence via `report_from_agent`.

## Reference Router
Load on demand via `konoha.get_skill("jonin-skill/<ref>")`:

| If the frontend task involves... | Load Reference |
|---|---|
| 9-field design brief, 16 domain vectors & Anti-Template Gate | `jonin-skill/design-brief-rubric` |
| Taste-Skill anti-slop guidelines & editorial typography | `jonin-skill/taste-skill-frontend-expert` |
| Brief-driven design systems, tokens & semantic scales | `jonin-skill/design-system-architect` |
| All framework, React/Next/Svelte/Nuxt/Angular/Astro/CSS/a11y/mobile refs (38) | `jonin-skill/index-frameworks` |
| All motion, Framer, SVG, WebGL/GLSL, Spline & 3D game refs (11) | `jonin-skill/index-motion-3d` |
| 3D floating-island virtual office, spline arcs, HUD & radar minimap | `threlte-3d-virtual-office` |
| Concise ADHD-friendly action-first output | `jonin-skill/i-have-adhd` |

**Closing Invariant: Every UI deliverable must pass the Anti-Template Gate, `website_ai_detector`, `anti_slop` (100/100), and clean `pnpm` build/lint/check.**
