---
name: jonin-skill/ux-designer-workflow
description: End-to-end UX design, research evidence, information architecture, flows, heuristics, WCAG 2.2 accessibility, responsive/touch/i18n/RTL, complex UI states, AI UX trust guardrails, microcopy, and rendered-UI verification discipline.
---

# UX Designer Workflow

Use this reference alongside `jonin-skill/reference-style-design`, `jonin-skill/design-brief-rubric`, and `jonin-skill/design-system-architect` whenever framing a user experience, reviewing usability, or verifying complex application and marketing interfaces across Next.js, Nuxt, SvelteKit, and Angular.

## 1. User & Problem Framing

Define the problem before picking components, animations, or visual effects:

- **Problem statement**: Who is blocked, in what situation, trying to accomplish what outcome, and what fails today?
- **Primary user role & context**: Device mix, domain expertise, time pressure, environment (bright mobile glare, multi-monitor desktop, screen reader, keyboard-only).
- **Success metrics**: Observable task completion rate, time-to-task, error/recovery rate, accessibility pass status — not aesthetic slogans.
- **Explicit non-goals**: State what this screen or flow deliberately does NOT attempt to solve.
- **Fact vs assumption log**: Tag every constraint as `verified_fact` (analytics, usability session, support ticket, direct spec) or `assumption` (to be tested before locking architecture).

## 2. Primary Tasks & Research Evidence

1. **Top-3 critical tasks**: Rank the three journeys that deliver core value. Every primary layout decision must optimize these paths first.
2. **Evidence hierarchy** (strongest to weakest):
   1. Observed user behavior (usability sessions, recorded task failures, real usage/funnel logs).
   2. Direct user reports (support tickets, structured interviews with specific past incidents).
   3. Comparative/heuristic audit against real WCAG 2.2 and usability criteria.
   4. Stakeholder hypotheses (treat as testable prompts, never confirmed requirements).
3. **Unknown gaps**: Record unanswered user questions plainly (for example, offline tolerance, bulk-edit volume, locale mix) instead of inventing fictional personas.

## 3. Information Architecture, Navigation, Journeys & Task Flows

- **Hierarchy depth**: Keep primary navigation flat, predictable, and scoped to user mental models (group by task/domain, not backend table names or org charts).
- **Labeling clarity**: Use concise concrete nouns/verbs matching the user's vocabulary; avoid cute metaphors that force hover guesswork.
- **Progressive disclosure**: Show essential decision fields upfront; reveal advanced filters, diagnostics, or secondary metadata on demand without burying primary actions.
- **Task flow completeness**: Map every critical flow end-to-end:
  - Entry point & precondition -> Primary decision(s) -> Action & immediate feedback -> Confirmation -> Backtrack / edit / undo / error recovery path.
- **Navigation consistency**: Match desktop compact nav (`floating-frosted-capsule`, `split-command-pill`, `compact-side-rail`, or `editorial-popover-bar`) with mobile-only bottom dock (`data-bottom-dock`, `md:hidden`, zero hamburger drawer) while keeping routes reachable with zero dead ends.

## 4. Wireframes & Prototyping

1. **Structure before surface**: Validate layout grouping, content priority, and task sequence in low-fidelity wireframes/sketches before spending effort on shaders, 3D hero choreography, or surface polish.
2. **Real-content stress testing**: Replace placeholder filler immediately with extreme realistic inputs:
   - Very short labels (`"ID"`) and very long wrapping titles (`60+` characters).
   - Unbroken tokens (URLs, hashes, emails, IDs) to verify overflow wrapping.
   - Zero rows, `1` row, and `500+` rows.
   - Missing thumbnails, slow responses, and permission-denied fields.
3. **Interactive flow check**: Walk through click/keyboard paths end-to-end without narration to catch ambiguous button labels, hidden submit controls, or unrecoverable modal traps.

## 5. Visual Hierarchy, Typography, Color & Design Systems

- **Scan-first hierarchy**: Use scale, weight, alignment, and negative space to establish 3 clear reading tiers (primary focus -> supporting scan labels -> fine metadata). Do not rely on heavy borders around every card to fake structure.
- **Typography discipline**: Keep readable body measure (`45-75` characters), `1.5-1.65` body line-height, tabular numerals (`font-variant-numeric: tabular-nums`) in KPIs/tables/prices, and pairs from Jonin's seeded `CURATED_FONT_POOL`.
- **Tokenized semantic color**: Use Jonin canonical OKLCH tokens (`--bg`, `--text`, `--g1..--g4`, `--glass-bg`, `--glass-border`, `--glass-blur`, `--glass-highlight`) and semantic intent roles (`success`, `warning`, `danger`, `info`) — never rely on hue alone to communicate status (pair color with icon + text label).
- **Iconography**: Use Phosphor Icons (`@phosphor-icons/react`, `@phosphor-icons/vue`, `@phosphor-icons/svelte`, `@phosphor-icons/web`) or clean inline SVGs — zero emojis as UI chrome and zero banned `lucide-*` packages.
- **Component contracts**: Specify every reusable component's props, interactive states (`default`, `hover`, `focus-visible`, `active`, `disabled`, `loading`, `error`), responsive behavior, and keyboard contract.

## 6. Heuristic & Usability Review (Nielsen's 10)

Run this concrete defect sweep on every screen:

| Heuristic | Concrete Defect Check |
|---|---|
| 1. Visibility of system status | Every async action shows pending state, progress, timestamps, or confirmation; no silent clicks. |
| 2. Match real world | Dates, units, labels, and workflow steps follow user domain language, not raw API enums. |
| 3. User control & freedom | Destructive actions are guarded/reversible; modals close via `Esc`; multi-step flows allow back navigation without data loss. |
| 4. Consistency & standards | Identical actions share the same label, icon, placement, and keyboard shortcut across routes. |
| 5. Error prevention | Constrain invalid input upfront, display destructive scope clearly, disable duplicate submits while in flight. |
| 6. Recognition over recall | Keep context visible (active filters, selected count, parent breadcrumb, inline format hints) rather than forcing memory. |
| 7. Flexibility & efficiency | Support keyboard shortcuts, saved filters, sensible defaults, and bulk actions where expert repetition occurs. |
| 8. Aesthetic minimalism | Cut ornamental widgets, redundant KPIs, and competing chrome that obscure the primary task. |
| 9. Error recovery | Error messages state *what failed*, *why (plain language)*, and *exact recovery action* without raw stack traces. |
| 10. Help & documentation | Place concise contextual hints, tooltips, or empty-state quick-starts right where friction occurs. |

## 7. WCAG 2.2 Accessibility Requirements

- **Perceivable**:
  - Contrast `>= 4.5:1` for normal text and `>= 3:1` for large text (`>= 24px` or `>= 18.66px` bold) and UI component boundaries — measured against the **worst-case** gradient stop behind glassmorphic surfaces in both light and dark modes.
  - Meaningful `alt` text for informative images; `alt=""` for purely decorative visuals; captions/transcripts for video/audio.
  - Never convey validation, chart series, or status by color alone.
- **Operable**:
  - Complete keyboard operability (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Esc`, arrow keys in roving widgets like carousels/tabs/menus).
  - Clear visible focus indicator (`focus-visible` ring `>= 3:1` contrast, never `outline: none` without replacement) and un-obscured focus (WCAG `2.4.11 Focus Not Obscured` with sticky headers/bottom docks).
  - Target size minimum `24x24px` (WCAG `2.5.8` AA) and `44x44px` comfort target on touch/mobile controls.
  - Dragging movements (WCAG `2.5.7`) provide single-pointer click/button/keyboard alternatives.
  - No keyboard traps; skip link to `<main>` on multi-link pages.
- **Understandable**:
  - Programmatic `<label for>` bound to every input, clear format examples, `autocomplete` hints where relevant, and inline errors linked via `aria-describedby` + `aria-invalid="true"`.
  - Redundant-entry avoidance (WCAG `3.3.7`) across multi-step flows and accessible authentication without cognitive puzzles (WCAG `3.3.8`).
- **Robust**:
  - Semantic HTML (`<button>`, `<a>`, `<nav>`, `<main>`, `<header>`, `<table>`, `<fieldset>/<legend>`) before adding ARIA.
  - `aria-live="polite"` / `role="status"` for non-blocking saves and search counts; `role="alert"` for urgent failures.
  - Focus management: move focus into opened dialogs and restore focus to the trigger element on close.

## 8. Keyboard, Touch & Responsive Edge Cases

Verify across `375px`, `768px`, `1024px`, and `1440px` plus zoom/reflow:

- **Reflow & zoom**: `200%` text resize and `320px` CSS viewport reflow with zero horizontal page scroll and zero clipped controls (except intentional data-table internal scroll containers).
- **Safe areas & virtual keyboard**: Respect `env(safe-area-inset-top/bottom)` on mobile docks and keep active inputs/submit bars visible above mobile software keyboards.
- **Hover-less touch parity**: Never trap essential actions or tooltips behind `:hover` only; provide tap/focus equivalents.
- **Pointer gestures**: Set `touch-action: none` on active drag/3D orbit canvases without breaking vertical page scroll outside the viewport.
- **Motion & visual preferences**: Honor `prefers-reduced-motion: reduce` (swap spatial motion/3D spins for instant or `120ms` opacity crossfade + static poster), `prefers-color-scheme`, and `forced-colors: active` / high-contrast rings.

## 9. i18n & RTL Readiness

- **Text-expansion headroom**: Leave flexible wrapping and button width for `+30-40%` string growth (for example, Indonesian, German, French) — never hardcode fixed narrow pixel widths on buttons or tabs.
- **Logical CSS properties**: Prefer `margin-inline`, `padding-inline`, `inset-inline-start`, `border-inline-end`, and `text-align: start` over hardcoded `left`/`right`.
- **Directional mirroring**: Flip navigation arrows, progress chevrons, and slide directions in `dir="rtl"`; do NOT flip brand logos, clocks, media play icons, or checkmarks.
- **Locale formatting**: Format dates, times, numbers, lists, and currencies with `Intl.DateTimeFormat` / `Intl.NumberFormat` and handle plural rules via ICU/framework helpers rather than string concatenation (`count + " items"`).
- **Script & font fallback**: Verify line-height and fallback stacks cover accented Latin, CJK, Arabic/Hebrew, and non-Latin glyphs cleanly without clipped ascenders/descenders.

## 10. Complex UI Surfaces & Mandatory 6-State Matrix

### Surface-Specific Patterns
- **Forms**: Single-column scan rhythm by default; logical `<fieldset>` grouping; validate on blur/submit (avoid hostile keystroke-1 red errors); summarize multi-field errors at top linking to each field; preserve every user-entered value across failed submits.
- **Data tables**: Clear column alignment (text start, numbers end with `tabular-nums`), sticky header on long scroll, visible sort direction (`aria-sort`), active filter chips with one-click reset, bulk-selection summary bar, horizontal scroll container with edge cue on narrow screens.
- **Dashboards**: Top KPI summary -> middle trend/comparison charts (`3-5` coordinated colors, accessible table/text fallback) -> bottom actionable detail list; always show data freshness timestamp and scope filter.
- **Search**: Preserve query in URL for share/back; show result count in `aria-live`; debounce cleanly without wiping focus; on zero results offer spelling/filter-reset recovery actions.
- **Onboarding**: Optimize time-to-first-value; keep steps skippable where possible; show progress indicator; never block return users with forced product tours.

### Mandatory 6-State Matrix
Every data-backed view must intentionally design all six states before completion:
1. **`empty`** — First-time or zero-data state explaining value + single clear CTA (never blank whitespace).
2. **`loading`** — Layout-preserving skeleton or subtle spinner (prevent CLS); disable duplicate mutation triggers.
3. **`partial`** — Some widgets/rows loaded or permission-restricted while others degrade gracefully with clear inline notice.
4. **`error`** — Actionable message (what failed + retry/fallback path) preserving user input and filters.
5. **`offline` / `stale`** — Clear last-updated timestamp, read-only or queued-action banner, automatic/manual reconnect retry.
6. **`populated` / `success`** — Normal steady state plus crisp non-intrusive confirmation after mutations.

## 11. AI & Agentic UX Guardrails

When surfaces include LLM output, recommendations, or autonomous actions:

- **Calibrated trust & uncertainty**: Distinguish deterministic system facts from probabilistic AI suggestions; surface confidence cues or limitations plainly without anthropomorphic hype.
- **Attribution & provenance**: Show cited sources, inputs, or tool runs that produced an answer so users can verify before acting.
- **Consent & confirmation**: Require explicit human confirmation before sending external messages, mutating production data, spending budget, or deleting assets.
- **Human override & editability**: Always let users edit, refine, regenerate, dismiss, or complete the workflow manually without relying on AI.
- **Undo & auditability**: Provide undo/rollback paths and clear diff previews for generated changes; never dump raw internal agent monologues into end-user UI.
- **Latency & interruption**: Stream progress meaningfully with a working **Stop / Cancel** button and preserve partial results cleanly on cancel/error.

## 12. UX Writing & Microcopy

- **Verb-first CTAs**: Prefer `"Save workspace"`, `"Delete 3 logs"`, `"Retry sync"` over vague `"OK"`, `"Submit"`, or `"Confirm"`.
- **Actionable errors**: State cause + fix in plain active voice (`"File exceeds 10 MB limit. Compress it or upload a smaller PNG."`), never blame the user or show bare error codes.
- **Glossary consistency**: Pick one canonical term per concept (`workspace` vs `project`, `delete` vs `remove`) and reuse it across buttons, headings, toasts, and docs.
- **Zero AI fluff**: Cut filler intros, exclamation-heavy praise, emojis in labels, and vague marketing clichés from operational UI copy.

## 13. Rendered-UI Verification Discipline

**TypeScript compile, build success, and lint clean do NOT prove a UI is usable, legible, or accessible.** Verify the rendered application before delivery:

1. **DOM & semantic check**: Inspect landmarks, heading order (single logical `h1`, no skipped levels), button-vs-link semantics, and connected form labels in the live DOM (Playwright `ariaSnapshot()` / axe-core).
2. **Keyboard sweep**: Navigate primary journeys using `Tab`, `Shift+Tab`, `Enter`, `Space`, `Esc`, and arrow keys; confirm visible focus rings, no obscured focus under sticky headers/docks, and proper dialog focus return.
3. **Visual & theme sweep**: Capture and inspect rendered views at `375px`, `768px`, `1024px`, and `1440px` across `light`, `dark`, and `system` modes; verify zero overflow, zero glass-on-glass stacking, and contrast `>= 4.5:1` on worst-case stops.
4. **State sweep**: Exercise `empty`, `loading`, `partial`, `error`, `offline`/stale, and `populated` views — never verify only the happy-path mock.
5. **Motion & reduced-motion check**: Confirm JS motion runs smoothly via `motion/react`, `motion-v`, or `svelte/motion` + `motion` (never legacy `framer-motion` imports) and degrades cleanly under `prefers-reduced-motion: reduce`.
6. **Honest verification report**: Record which flows and viewports were actually rendered and checked versus unverified/blocked.

## Attribution & Provenance

This document is an original Konoha-authored UX workflow synthesis for `@jonin`. UX framing, IA, usability heuristic, accessibility, state-matrix, and AI UX concepts were selectively adapted from `szilu/ux-designer-skill` at commit `342ccb82d01fed36905f8083e97d1f690188acdc` (MIT License, Copyright (c) 2026 Szilárd Hajba) and frontend design verification principles from `anthropics/skills` (`skills/frontend-design`) at commit `c82f95bc9d46711013adb11f692bcd915f559ce0` (per-skill Apache-2.0 License).
