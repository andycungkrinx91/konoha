---
name: jonin-skill/design-brief-rubric
description: Design brief 9-field contract, 16 illustrative domain IA vectors, and 6-point Anti-Template Gate for Jonin.
---

# Jonin: Design Brief, Illustrative Domain Vectors & Anti-Template Gate

## 9-Field Design Brief (`build_from_text` / `build_from_source`)
Complete all 9 fields before authoring any code. Mark any inferred value `[inferred]` — never leave a field blank:

| Field | Required Content |
|---|---|
| `product` | Exact name, core capability, and domain positioning |
| `industry` | Vertical, market segment, and competitive context |
| `audience` | Primary user personas, technical literacy, and device split |
| `primary_objective` | Single measurable outcome the interface exists to drive |
| `user_outcome` | What the visitor or operator accomplishes end-to-end |
| `information_architecture` | Exact routes, section order, and content hierarchy |
| `interactions` | JS-driven Motion, scroll choreography, and Three.js / WebGL / Canvas scenes |
| `visual_identity` | Typography pairing (`CURATED_FONT_POOL`), 4-stop analogous OKLCH palette (`--g1..--g4`), single-layer glass tokens |
| `technical_constraints` | Target framework (Next.js / Nuxt / SvelteKit / Angular), performance, WCAG AA, and `prefers-reduced-motion` |

### Reference Style Board Companion Fields
- `font_pair`: Selected display + body pairing from `CURATED_FONT_POOL` (never a single default face).
- `gradient_palette`: 4-stop analogous OKLCH values for `--g1..--g4` in both light and dark modes.
- `hero_layout_pattern`: Creative full-width `w-full` stage (`asymmetric-editorial-split`, `spatial-stage-spotlight`, `kinetic-type-curtain`, `bento-mosaic-showcase`, or `cinematic-3d-carousel`).
- `desktop_nav_pattern`: Seeded compact `14px-16px` frosted pattern (`floating-frosted-capsule`, `split-command-pill`, `compact-side-rail`, or `editorial-popover-bar`).
- `primary_glb_path`: Watertight `@yamanaka` `.glb` model path + static high-res poster fallback (`loading="eager"`).
- `error_routes`: Distinct artistic `404` and `500` compositions mapped per framework router.

## 16 Illustrative Domain IA Vectors (Examples, Not Templates)
Deviate whenever the brief says otherwise:
- `corporate_business`: Mission & proof, capability areas, leadership, locations, contact
- `saas_enterprise`: Product surface, workflow proof, pricing (only if tiered), docs entry, trial
- `ai_developer_tools`: Capability demo, model/tool catalog, API quickstart, live playground, changelog
- `admin_operations`: Dense control surface, status overview, filters, tables, detail drawers, audit trail
- `creative_agency_studio`: Manifesto, selected work, capability narrative, process, contact
- `personal_portfolio`: Identity, selected work with case depth, writing, availability
- `architecture_interior`: Project index, spatial galleries, materials palette, studio narrative
- `education_research`: Program/curriculum structure, faculty, research output, apply
- `media_journalism`: Front page, article reader, section indexes, author pages, archive
- `hospitality_travel`: Destination story, rooms/experiences, availability inquiry, location
- `healthcare_wellness`: Services, clinical credentials, patient preparation, booking
- `finance_fintech`: Product mechanics, security/compliance proof, calculators, onboarding
- `legal_advisory`: Practice areas, partner profiles, case precedents, consultation
- `nonprofit_civic`: Cause evidence, impact ledger, programs, volunteer/donate
- `event_conference`: Program schedule, speakers, venue/logistics, registration
- `ecommerce_retail`: Catalog, product detail, cart, checkout (ONLY when the brief states commerce requirements)

## 6-Point Anti-Template Gate
Fail any check -> redesign, do not restyle:
1. Every art-direction choice traces to the brief.
2. Every section maps to a brief objective.
3. Zero unrequested commerce, SaaS pricing, cart, checkout, or testimonial walls.
4. Layout is not recycled from a prior project.
5. Motion and 3D are justified by the brief.
6. Responsive behavior is specified for 375px, 768px, and 1440px.

## Creative Direction & Anti-Template Mandate
- Be as creative, bold, and unexpected as possible in layout, choreography, spatial staging, interaction, and visual effects tailored directly to the 9-field brief.
- Reject SaaS/AI template defaults (cookie-cutter hero + 3 cards + pricing + testimonial wall).
- Do not restrict effect types, composition rhythms, or interaction metaphors beyond the hard technical, color, and glassmorphism guardrails below.

## Color Guardrail Rubric (4-Stop Analogous OKLCH)
- **Single Analogous Hue Family**: Derive `--g1..--g4` (aliased to `--grad-1..--grad-4`) from one analogous OKLCH hue family shared across both light and dark modes (e.g. warm amber/terracotta/ochre `38°–76°` or sage/emerald `145°–178°`).
- **Chroma & Monotonic Lightness**:
  - Light mode: chroma `<= 0.13`, tinted non-`#fff` `--bg` (e.g. `oklch(0.96 0.012 72)`), monotonic lightness step gap `>= 0.12` across `--g1..--g4` (`0.76 -> 0.64 -> 0.52 -> 0.40`).
  - Dark mode: chroma `<= 0.10`, tinted non-`#000` `--bg` (e.g. `oklch(0.14 0.014 45)`), monotonic lightness step gap `>= 0.12` across `--g1..--g4` (`0.32 -> 0.45 -> 0.58 -> 0.71`).
- **Canonical Tokens Defined Once Per Mode**: Emit `--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur` (`20px` light / `24px` dark), and `--glass-highlight` once per mode, aliasing `--grad-1: var(--g1)`..`--grad-4: var(--g4)`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas: var(--bg)`, `--text-primary: var(--text)`, `--bg-glass: var(--glass-bg)`, and `--border-hairline: var(--glass-border)` without duplication.
- **Explicitly Banned Colors & Combos**:
  - Banned hues `255°–355°` plus `234°–255°` (indigo, purple, violet, magenta, fuchsia, orchid, hot pink, lavender, lilac, periwinkle, royal blue).
  - Banned neon cyan (`185°–215°`, chroma `> 0.14`), electric lime, and default SaaS blue (`#3B82F6` and close neighbors).
  - Banned combinations: `orange->pink`, `teal->purple`, `cyan->magenta`, and high-saturation complementary clashes.

## Single-Layer Glassmorphism & Contrast Rubric
- **One Blur Radius System-Wide**: Always reference `var(--glass-blur)` (`20px` in light mode, `24px` in dark mode) — never use arbitrary fixed pixel blurs or vary blur per card.
- **Token-Tinted Translucency**: Derive `--glass-bg` from `--bg` and `--g1` via `color-mix(in oklch, ...)` — never pure white `rgba(255,255,255,...)` or pure black `rgba(0,0,0,...)`.
- **Non-Stacked Discipline**: Strictly **NO glass stacked on glass**; nested inner pills, badges, or drawers inside a glass card must use solid or non-blurred tinted surfaces.
- **Clean Hairlines & Solid Fallback**: Keep crisp `1px` `--glass-border` and subtle `inset 0 1px 0` `--glass-highlight` with **no colored glow and no neon outline**. Include `@supports not (backdrop-filter: blur(1px))` solid surface fallback.
- **Real Tonal Backdrop & Worst-Case AA**: Place glass over real tonal variation (`--grad-ambient` / photography / spatial canvas) and verify `>= 4.5:1` (`>= 3:1` large text) against the worst-case gradient stop behind every card in both light and dark modes.

## JS-Driven Motion & First-Class Three.js Rubric
- **Never CSS-Only**: Every animation and visual effect MUST be driven by JS (`motion/react`, `svelte/motion` + `motion`, `motion-v` + `motion`, `motion` JS API + Signals, Web Animations API, `requestAnimationFrame`, Canvas, WebGL/Three.js, or SVG scripting; CSS is supporting only).
- **First-Class Three.js Across All 4 Frameworks**: `three`, `@react-three/fiber` (Next.js), `@tresjs/core` (Nuxt), `@threlte/core` (SvelteKit), and `angular-three` (Angular) + WebGL/Canvas are first-class supported.
- **Idiomatic Mount/Cleanup & Token Color Reads**: Always mount/dispose inside each framework's lifecycle (`useEffect`, `onMounted`/`onBeforeUnmount`, `onMount`/`$effect`, `afterNextRender` + `NgZone.runOutsideAngular()` + `DestroyRef`), use `THREE.Timer` (or RAF delta) + `THREE.PCFShadowMap` (ban `THREE.Clock` / `PCFSoftShadowMap`), and read palette colors dynamically via `getComputedStyle(...)` — never hardcode hex/RGB colors in JS or shader sources.

## Pre-Scaffold Brief Verification Checklist
- [ ] All 9 fields populated (`[inferred]` tagged where appropriate; zero blanks).
- [ ] Reference Style Board companion fields (`font_pair`, `gradient_palette`, `hero_layout_pattern`, `desktop_nav_pattern`, `primary_glb_path`, `error_routes`) recorded.
- [ ] Creative direction differs structurally from prior builds and rejects SaaS/AI defaults.
- [ ] 4-stop analogous OKLCH palette satisfies hue, chroma (`<= 0.13` light / `<= 0.10` dark), monotonic lightness-gap (`>= 0.12`), and tinted non-`#fff`/`#000` `--bg` rules in both modes.
- [ ] Canonical tokens `--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur`, `--glass-highlight` emitted once per mode with clean aliases (`--grad-1..--grad-4`, `--grad-mesh`, `--grad-ambient`, `--bg-canvas`, `--text-primary`, `--bg-glass`, `--border-hairline`).
- [ ] Zero banned hues (`234°–355°`, neon cyan `185°–215°` chroma `> 0.14`, electric lime, `#3B82F6`) and zero banned combos (`orange->pink`, `teal->purple`, `cyan->magenta`, complementary pairs).
- [ ] Glass tokens define single `--glass-blur` (`20px`/`24px`), `color-mix(in oklch, ...)` tint, `@supports not` fallback, zero glass-on-glass, zero colored glow/neon outline, and `>= 4.5:1` worst-case AA contrast.
- [ ] Motion & Three.js scenes are JS-driven (never CSS-only), read CSS tokens via `getComputedStyle(...)`, use `THREE.Timer` + `THREE.PCFShadowMap`, and bind framework cleanup lifecycles.
- [ ] Responsive behavior verified for `375px`, `768px`, and `1440px`, with `Build by konoha` signature and `rtk npx aislop scan --changes` = `100/100`.

## Contrast & Token Derivation Matrix (Worst-Case Verification)
Verify contrast against the worst-case gradient stop behind any glass card before coding:

| Mode | `--bg` (Non-`#fff`/`#000`) | `--text` | `--glass-blur` | `--g1..--g4` Analogous Hue Band | Worst-Case Text Contrast |
|---|---|---|---|---|---|
| `light` | `oklch(0.96 0.012 72)` | `oklch(0.18 0.018 48)` | `20px` | `38°–76°` (`C <= 0.13`, `L` step `0.12`) | `>= 10:1` (`>= 4.5:1` AA) |
| `dark` | `oklch(0.14 0.014 45)` | `oklch(0.94 0.012 72)` | `24px` | `40°–76°` (`C <= 0.10`, `L` step `0.13`) | `>= 11:1` (`>= 4.5:1` AA) |
| `system` | Matches active `prefers-color-scheme` | Resolved dynamically | `20px` / `24px` | Same hue family across both modes | Verified in both modes |

### Framework Lifecycle Matrix for JS Motion & Three.js
| Framework | Animation & Motion Engine | First-Class 3D / WebGL | Mount & Cleanup Lifecycle |
|---|---|---|---|
| **Next.js 16** | `motion/react`, WAAPI, RAF, Canvas/SVG | `three`, `@react-three/fiber` | `'use client'` + `useEffect` (`cancelAnimationFrame`, `.dispose()`) |
| **Nuxt 4** | `motion-v` + `motion`, WAAPI, RAF, Canvas/SVG | `three`, `@tresjs/core` | `<ClientOnly>` + `onMounted()` / `onBeforeUnmount()` |
| **SvelteKit 2** | `svelte/motion` + `motion`, WAAPI, RAF, Canvas/SVG | `three`, `@threlte/core` | `onMount()` / `$effect` teardown + `onDestroy()` |
| **Angular 20+** | `motion` JS API + Signals, WAAPI, RAF, Canvas/SVG | `three`, `angular-three` | `afterNextRender()` + `NgZone.runOutsideAngular()` + `DestroyRef.onDestroy()` |

### Allowed & Banned Color Audit Quick Reference
1. **Allowed**: Analogous OKLCH stops (`--g1..--g4`) sharing one hue family in light and dark modes (e.g. warm amber/terracotta/ochre `38°–76°` or sage/emerald `145°–178°`).
2. **Banned Hues**: `255°–355°` and `234°–255°` (`purple`, `violet`, `indigo`, `magenta`, `fuchsia`, `orchid`, `hot pink`, `lavender`, `lilac`, `periwinkle`, `royal blue`), neon cyan (`185°–215°`, `C > 0.14`), electric lime, and default SaaS blue (`#3B82F6` and close neighbors).
3. **Banned Combos**: `orange->pink`, `teal->purple`, `cyan->magenta`, complementary pairs, and `background-blend-mode: screen`.
4. **Glass Surface Rule**: Single blur (`var(--glass-blur)`), `color-mix(in oklch, ...)` `--glass-bg`, `@supports not (backdrop-filter: blur(1px))` fallback, real tonal backdrop, **NO glass stacked on glass**, and **no colored glow / no neon outline**.
5. **Motion & 3D Rule**: Never CSS-only; all motion/effects and Three.js scenes (`three`, `@react-three/fiber`, `@tresjs/core`, `@threlte/core`, `angular-three`) are JS-driven, read CSS tokens via `getComputedStyle(...)`, and clean up on teardown.
6. **Runtime & Signature Rule**: `THREE.Timer` + `THREE.PCFShadowMap` (ban `THREE.Clock` / `PCFSoftShadowMap`), `touch-action: none` on drag targets, `data-theme-toggle`, `data-bottom-dock` (`md:hidden`), custom `404`/`5xx` views, Phosphor icons (no `lucide-*`, 0 emojis), `konoha dev`, and `Build by konoha`.
