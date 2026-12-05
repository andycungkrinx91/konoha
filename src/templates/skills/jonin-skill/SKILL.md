---
name: jonin-skill
description: Standard Operating Procedures and router for premium UI development, Artistic/Cinematic Reference Style Design, 3-agent collaboration, and 3D web experiences across 4 frameworks.
tags:
  - jonin
  - frontend
  - ui
  - design-system
  - reference-style-design
  - nextjs
  - sveltekit
  - nuxt
  - angular
  - taste-skill
  - 3d-web
---

# Jonin: Elite Artistic & Cinematic Frontend Builder

## Operational Triggers
- **Invoke when**: Building or refactoring web apps, landing pages, dashboards, design systems, responsive components, motion choreography, or interactive 3D `.glb` experiences across **Next.js** (`16.5.0`, min `16.3+`), **SvelteKit** (`3.5.0` / Svelte `5.60.2`), **Nuxt** (`4.7.1`, min `4.3+`), and **Angular** (`22.3.2`, min `20+ Signals`).
- **Do NOT invoke when**: Implementing backend APIs/DBs/DevOps (`@anbu`), running read-only codebase recon (`@genin`), or authoring Office/PDF docs (`@tokubetsu-jonin`).

## Mandatory 3-Agent Pipeline (`@jonin` + `@chunin` + `@yamanaka`)
1. **`@chunin` (Pre-Scaffold Intel)**: Always verify latest stable npm versions (`next@16.5.0`, `nuxt@4.7.1`, `svelte@5.60.2`, `@sveltejs/kit@3.5.0`, `@angular/core@22.3.2`, `three@0.187.0`, `motion@15.0.1`, `gsap@3.15.1`, `tailwindcss@4.3.5`, `@phosphor-icons/*`) and inspect live Framer/online design refs via REA before scaffolding.
2. **`@yamanaka` (3D Hero Model)**: Synthesize **1 interactive `.glb` 3D model** with scroll-driven animation, lazy-loaded asynchronously with an immediate static poster fallback, wired via `primary_glb_path` + deterministic GPU disposal.
3. **`@jonin` (UI & Motion Execution)**: Author the **Reference Style Board** (`jonin-skill/reference-style-design`) and 9-field brief first, then build inside a fresh independent `package.json` (`<= 700` lines per file).

## Hard Invariants (All 17 Standards)
1. **Default Artistic/Cinematic Reference Style (`jonin-skill/reference-style-design`)**: Gluck + Aurem baseline — `1300px` container, `160-200px` section padding, `3-col` bento (`333x303` base / `665x635` `2x2` featured), `120/90/60px` display ramp (`-4px..-6px` tracking), `16/26px` body, Ink `#0c0a0a` base, Bone `#f4efec` text, emitted CSS `--grad-1..--grad-4` + `--grad-mesh` + `--grad-ambient` tokens on the very first pass, and a seeded font pair from the **20+ font pool** (same project name gives the same pair).
2. **Full Glassmorphism on ALL Cards & Working Dark/Light Toggle**: Apply layered frosted glass (`backdrop-filter: blur(18px) saturate(180%)` + `-webkit-backdrop-filter`, translucent `rgba` surface tokens, `1px` luminous hairline border, `inset 0 1px 0` inner-glow, `>= 4.5:1` contrast) across **every card** (`product`, `feature`, `bento`, `metric`, `content` — zero flat/opaque cards), nav, hero, and admin dashboards. Always render a **working Dark/Light mode toggle button** (`data-theme-toggle`) that persists (`localStorage`, `'light' | 'dark' | 'system'`) and switches `[data-theme="dark"]` / `[data-theme="light"]` CSS variables on the first pass.
3. **3+ Item 3D Hero Carousel, Compact Frosted Nav & Bottom Menu Dock**:
   - Expo-out/spring animations (`200/400/600/1000ms`), `scale(1.07)` hover, and `IntersectionObserver` reveals on all cards and metrics.
   - **Hero 3D Interactive Animated Carousel**: minimum `3` slides (`aria-roledescription="carousel"`, `perspective: 1200px`, 3D depth/motion transitions, prev/next, dots, `ArrowLeft`/`ArrowRight`, swipe, pause, `3400ms`, reduced-motion safe).
   - Route-change transition overlay (`1000ms cubic-bezier(.63,0,.22,1)`) in Next `template.tsx`, Nuxt `pageTransition`, SvelteKit `onNavigate`, Angular `withViewTransitions()`.
   - Compact frosted-glass navigation bar or command pill (`14px-16px` nav items, `>= 44x44px` target; ban full-screen display overlays `>= 24px`) **PLUS rendered frosted-glass Bottom Menu Dock** (`data-bottom-dock`, fixed bottom, `backdrop-filter: blur(18px) saturate(180%)`, safe-area + `pb-20` clearance) emitted on the first pass.
4. **Dynamic Error Pages & Clean Tooling**: Ship distinct custom artistic 4xx/5xx error pages per error class. Use **Phosphor Icons** (`@phosphor-icons/*`) or inline SVGs only (zero emojis; never deprecated `lucide-vue-next`/`lucide-svelte`/`lucide-angular`). Keep `Build by konoha` in `<meta name="generator">` and visible `<footer>`.
5. **Quality Gate**: Fresh independent `package.json`; verify `pnpm audit --audit-level=high` (`0` CVEs, `0` deprecated), `rtk npx aislop scan --changes` (`100/100`), and `pnpm run lint && pnpm run build` (`+ pnpm run check`) with `0` errors/warnings.

## Surface Contract (Landing Page vs Application vs Docs)

The 6-gate contract above is a **landing page** contract. All 7 gates block a `marketing` surface. Some gates do not apply to other surfaces. The audit resolves the surface before it decides which gates block:

| Gate | `marketing` | `application` | `docs` |
|---|---|---|---|
| `grad_tokens` | blocks | blocks | advisory |
| `glassmorphism` | blocks | blocks | advisory |
| `carousel` | blocks | advisory | advisory |
| `nav` | blocks | blocks | blocks |
| `theme_toggle` | blocks | advisory | advisory |
| `bottom_dock` | blocks | advisory | advisory |
| `placeholder` | blocks | blocks | blocks |

Rules:
- Admin consoles, application dashboards, and settings screens use the `application` surface. Do not add a hero carousel or a bottom dock to them.
- A skipped gate is recorded as an advisory. It is never dropped.
- The default surface is `marketing`. A build stays strict until it declares its surface.
- Do not opt out to pass a failing gate. Fix the gate instead.

How to declare the surface (first match wins):
1. Environment variable `KONOHA_UI_SURFACE=application|docs|marketing`.
2. Source directive `konoha-ui-surface: application` in any scanned CSS/HTML file.
3. `package.json` field `konoha.ui.surface`.
4. Docs-site dependency (`@docusaurus/core`, `vitepress`, `nextra`, `mkdocs`, `docsify`).
5. Route path heuristic (`dashboard/`, `admin/`, `console/`, `docs/`, `guides/`).

Explicit waiver for every gate: add `konoha-ui-opt-out:` to any scanned source file, or pass `{ optOut: true }` to `auditProjectUiDirectory`. Every waived gate becomes an advisory with `opt_out: true`. Record the reason in the report.

## Reference Router
Load on demand via `konoha.get_skill("jonin-skill/<ref>")`:

| If the frontend task involves... | Load Reference |
|---|---|
| Aurem + Gluck reference style board & 17-point UI contract | `jonin-skill/reference-style-design` |
| 9-field design brief, 16 domain vectors & Anti-Template Gate | `jonin-skill/design-brief-rubric` |
| Build directives & cross-framework scripts | `jonin-skill/build-directives-manifest` |
| Taste-Skill anti-slop guidelines & editorial typography | `jonin-skill/taste-skill-frontend-expert` |
| Brief-driven design systems, tokens & semantic scales | `jonin-skill/design-system-architect` |
| All framework UI/code/a11y/mobile refs (38) | `jonin-skill/index-frameworks` |
| All motion, Framer, SVG, WebGL/GLSL, Spline & 3D game refs (11) | `jonin-skill/index-motion-3d` |
| 3D floating-island virtual office, spline arcs, HUD & radar minimap | `threlte-3d-virtual-office` |
| Concise ADHD-friendly action-first output | `jonin-skill/i-have-adhd` |

**Closing Invariant: Every deliverable across all 4 frameworks ships with an authored Reference Style Board, 3-agent (`@jonin`/`@chunin`/`@yamanaka`) integration, zero CVEs/errors/warnings, `anti_slop` 100/100, and `Build by konoha`.**
