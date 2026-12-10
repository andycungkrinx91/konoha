# Angular 20+ Code Expert & Architectural Guidelines

Comprehensive implementation standards for **Angular 20+** (Standalone Components + Signals + Tailwind CSS v4) projects using `pnpm` exclusively.

## 🏗️ Technical Directives
- **Package Manager**: `pnpm` exclusively (`pnpm dlx @angular/cli@latest new <path> --style=scss --routing=true --ssr=false`, `pnpm install`, `pnpm run start --open`).
- **Reactivity**: Angular Signals (`signal()`, `computed()`, `effect()`) for state management and reactive filters.
- **Components**: Standalone components (`standalone: true` or default in Angular 19/20+).
- **Theme Engine**: Adaptive Dark & Light Mode canonical OKLCH tokens (`--g1..--g4`, `--bg`, `--text`, `--glass-bg`, `--glass-border`, `--glass-blur`, `--glass-highlight`) with clean aliases.
- **Motion & 3D Engine**: Official `motion` JS API (`animate`, `inView`, `scroll`, `stagger`, `spring`) plus FIRST-CLASS Three.js (`three`, `angular-three`, `THREE.Timer` + `THREE.PCFShadowMap`, CSS token reads via `getComputedStyle(...)`) inside `afterNextRender()` + `NgZone.runOutsideAngular()` with `DestroyRef` cleanup — see `jonin-skill/motion-angular`.
- **Signature**: `<meta name="generator" content="Build by konoha">` in `src/index.html` and visible `Build by konoha` signature in `<footer>`.

---

## 🎨 Dynamic Storytelling & Visual Standards (Astra/Fable Direction)

All generated Angular code must follow dynamic, domain-driven composition rather than a rigid boilerplate template:
1. **Creative Direction & Analogous OKLCH Palette**: Be bold and unexpected per the 9-field brief (no SaaS/AI defaults). Use a 4-stop analogous OKLCH palette sharing one hue family across light and dark modes (chroma `<= 0.13` light / `<= 0.10` dark, lightness steps `>= 0.12`, tinted non-`#fff`/`#000` `--bg`, zero banned hues `234°–355°`, neon cyan, electric lime, `#3B82F6`).
2. **Bespoke Hero Storytelling**: Compose the hero around the product domain (interactive workbench, kinetic typography stage, editorial split showcase, or 3D preview). Do not force a 4-slide hero carousel or 5 carousels per site unless requested.
3. **JS-Driven Motion & 3D Spring Choreography**: Every animation/effect must be JS-driven (never CSS-only); use `motion` spring physics (`jonin-skill/motion-angular`) plus first-class Three.js (`three` / `angular-three`) reading CSS token colors via `getComputedStyle(...)` with `prefers-reduced-motion` support.
4. **Domain-Scoped Data & Filters**: When building e-commerce or catalog apps, provide rich reactive datasets with search, category filters, and sorting using Angular `computed()`; for SaaS, dashboards, or portfolios, scope data structures to that specific domain.
5. **Zero-Emoji Policy in UI**: Clean vector icons strictly from `@phosphor-icons/web` CSS classes or hand-exported inline SVGs. Emojis in buttons, navigation, and badges are strictly forbidden.
6. **Konoha Generator Signature**: Mandatory `<meta name="generator" content="Build by konoha">` and footer signature `Build by konoha`.

---

## 💻 Production-Ready Angular 19+ Component Templates

### 1. `src/styles.scss` (4-Stop Analogous OKLCH Palette & Single-Layer Glassmorphism)
```scss
:root,
[data-theme="light"] {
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

  /* Canonical aliases */
  --bg-canvas: var(--bg);
  --text-primary: var(--text);
  --bg-glass: var(--glass-bg);
  --border-hairline: var(--glass-border);
  --glass-specular: var(--glass-highlight);
  --grad-1: var(--g1);
  --grad-2: var(--g2);
  --grad-3: var(--g3);
  --grad-4: var(--g4);
  --theme-primary: var(--grad-3);
  --theme-accent: var(--grad-4);
  --theme-gradient: linear-gradient(135deg, var(--grad-1) 0%, var(--grad-2) 34%, var(--grad-3) 68%, var(--grad-4) 100%);
  --grad-ambient: radial-gradient(circle at 14% 18%, color-mix(in oklch, var(--grad-1) 20%, transparent) 0%, transparent 48%), radial-gradient(circle at 86% 16%, color-mix(in oklch, var(--grad-2) 18%, transparent) 0%, transparent 46%), radial-gradient(circle at 78% 82%, color-mix(in oklch, var(--grad-3) 16%, transparent) 0%, transparent 52%), radial-gradient(circle at 18% 84%, color-mix(in oklch, var(--grad-4) 18%, transparent) 0%, transparent 50%);
  --theme-surface: var(--glass-bg);
  --theme-border: var(--glass-border);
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
}

/* Optional brief-derived sage/emerald analogous OKLCH alternate */
[data-theme="botanical-dark"] {
  --bg: oklch(0.15 0.015 158);
  --text: oklch(0.94 0.012 152);
  --g1: oklch(0.32 0.075 148);
  --g2: oklch(0.45 0.085 156);
  --g3: oklch(0.58 0.095 164);
  --g4: oklch(0.71 0.085 174);
  --glass-bg: color-mix(in oklch, color-mix(in oklch, var(--bg) 84%, var(--g1)) 74%, transparent);
  --glass-border: color-mix(in oklch, var(--text) 18%, transparent);
  --glass-blur: 24px;
  --glass-highlight: inset 0 1px 0 color-mix(in oklch, var(--text) 20%, transparent), 0 16px 40px color-mix(in oklch, var(--bg) 52%, transparent);
}

body {
  background-color: var(--bg);
  background-image: var(--grad-ambient);
  color: var(--text);
}

.glass-surface {
  background: linear-gradient(145deg, var(--glass-bg), color-mix(in oklch, var(--bg) 62%, transparent));
  backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  border: 1px solid var(--glass-border);
  box-shadow: var(--glass-highlight);
}
@supports not (backdrop-filter: blur(1px)) {
  .glass-surface {
    background: color-mix(in oklch, var(--bg) 92%, var(--g1));
  }
}

/* Animate cards and accents using the 'motion' JS API (animate, stagger, spring, inView, scroll) inside afterNextRender + DestroyRef — never CSS-only effects. Zero glass-on-glass, zero colored glow / neon outline. */
```

### 2. `theme-switcher.component.ts` (Optional — only when the brief has multiple themes)

> Emit a theme control only when the design brief defines more than one theme. Token ids and storage key are project decisions.

---

## 📋 Taste-Skill Pre-Flight Checklist for Angular 19/20+ Projects (Scoped to Angular Builds Only)
- [ ] Adaptive Dark & Light Mode semantic CSS variables configured in `src/styles.scss` / `src/styles.css`.
- [ ] Bespoke hero storytelling and section layout tailored to the domain.
- [ ] Motion choreography (`motion` JS API with `afterNextRender` & `DestroyRef`) with spring physics and `prefers-reduced-motion` support.
- [ ] All interactive icons rendered via `@phosphor-icons/web` CSS classes or inline SVGs (zero emojis in UI).
- [ ] `<meta name="generator" content="Build by konoha">` in `src/index.html` and `Build by konoha` signature in `<footer>`.
- [ ] `pnpm run lint` and `pnpm run build` finish with 0 errors and 0 warnings.


## Mandatory Package Manager & Modern Versioning Standards

1. **Strict `pnpm` Only**:
   - ALL dependency installations, script executions, and validation commands MUST use `pnpm` (`pnpm install`, `pnpm run build`, `pnpm dev`, `pnpm add <pkg>`).
   - NEVER use `npm` or `yarn`.

2. **Current Stable Framework Policy (verified 2026-08-27)**:
   - Resolve package versions from official release pages and the pnpm registry immediately before scaffolding; never treat this document as a permanent `latest` pin.
   - Tested stable baselines: **Next.js 16.3 + React 19**, **SvelteKit 2 stable + Svelte 5** (SvelteKit 3 is release-candidate and must not be selected unless explicitly requested), **Nuxt 4.3 + Vue 3.5**, and **Angular 20+** with standalone components and Signals.
   - Use the framework's mandated styling approach (fully custom-themed Tailwind v4 for Next.js, scoped `<style>` blocks for SvelteKit, hand-written theme for Nuxt, SCSS for Angular) and the framework-specific Phosphor Icons package (`@phosphor-icons/react` / `@phosphor-icons/web` / `@phosphor-icons/vue`) — never a Lucide package. Commit the generated `pnpm-lock.yaml`, run `pnpm audit --audit-level=high`, and run every framework validation command before completion.


### Pre-Scaffolding Security & CVE Pre-Flight Standards
- **Zero-Day & CVE Vulnerability Guard**: Verify all package versions against known security advisories before installation.
- **Audit Verification on First Init**: Run No known vulnerabilities found after installation to confirm 0 high/critical vulnerabilities.
- **Supply-Chain Hardening**: Use exact or strict caret ranges for verified stable releases (e.g. Next.js 16 / React 19, Svelte 5, Nuxt 3.15+, Angular 19+).
