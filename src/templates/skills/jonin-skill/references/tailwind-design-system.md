# Tailwind 4 Design System Expert

> Read when: styling UI with Tailwind CSS v4, defining design tokens, building responsive layouts, adding dark mode, animations, or extracting CSS components.

## Tailwind v4 Setup

- **Stable Version Only**: ALWAYS install and use the stable version of Tailwind CSS. NEVER use beta, alpha, or pre-release tags (e.g. do NOT use `@next`, `@beta`, `@rc`, or `@alpha` when running `pnpm add` or configuring package versions).
- Use `@import "tailwindcss";` instead of legacy `@tailwind` directives.
- Prefer CSS-first configuration with `@theme` rather than `tailwind.config.ts`.
- Use native container query variants such as `@md:`.

```css
/* app.css / globals.css */
@import "tailwindcss";

@theme {
  /* Shared Analogous OKLCH Warm Amber/Terracotta/Ochre Palette (C <= 0.13 light, monotonic L step >= 0.12) */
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

  /* Canonical Aliases */
  --color-surface: var(--bg);
  --color-surface-elevated: color-mix(in oklch, var(--bg) 90%, var(--g1));
  --color-text-primary: var(--text);
  --color-text-secondary: color-mix(in oklch, var(--text) 68%, var(--bg));
  --font-sans: "Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif;
  --font-display: "Clash Display", ui-sans-serif, system-ui, sans-serif;
  --radius-card: 1.5rem;

  --color-brand: var(--g3);
  --color-brand-foreground: var(--bg);
  --color-accent: var(--g2);
  --grad-1: var(--g1);
  --grad-2: var(--g2);
  --grad-3: var(--g3);
  --grad-4: var(--g4);
  --grad-mesh: linear-gradient(135deg, var(--grad-1) 0%, var(--grad-2) 34%, var(--grad-3) 68%, var(--grad-4) 100%);
  --grad-ambient: radial-gradient(circle at 14% 18%, color-mix(in oklch, var(--grad-1) 20%, transparent) 0%, transparent 48%), radial-gradient(circle at 86% 16%, color-mix(in oklch, var(--grad-2) 18%, transparent) 0%, transparent 46%), radial-gradient(circle at 78% 82%, color-mix(in oklch, var(--grad-3) 16%, transparent) 0%, transparent 52%), radial-gradient(circle at 18% 84%, color-mix(in oklch, var(--grad-4) 18%, transparent) 0%, transparent 50%);
  --gradient-primary: var(--grad-mesh);
  --gradient-ambient: var(--grad-ambient);
}
```

> **Note on Themes:** Define ONE project-specific semantic token set from the design brief (the values above are placeholders). A theme switcher, a `[data-theme]` matrix, or a `localStorage` theme key is added ONLY when the brief calls for user-selectable themes. Never reuse another project's palette or token names.

Token names automatically create utility classes (e.g., `--color-brand` becomes `bg-brand`, `text-brand`, `border-brand`).

## Visual Excellence & Micro-Animations

Never deliver flat, basic designs. Use premium aesthetics:

1. **4-Gradient Color System over Flat/2-Stop Shells**: Always apply the 4-stop / 4-color gradient system (`var(--gradient-primary)` and ambient canvas mesh `var(--gradient-ambient)`) across ambient backgrounds, hero panels, buttons, and accent surfaces — never flat single-color or 2-stop stock shells.
2. **Icons**: ALWAYS use Phosphor Icons (`@phosphor-icons/react` for Next.js, `@phosphor-icons/web` CSS classes for SvelteKit/Nuxt/Angular) — never a Lucide package (AI-scaffold fingerprint). **Icons follow the brief's color system** (solid brand, muted, or 4-stop gradient) — pick one treatment and apply it consistently. For a gradient treatment, define an SVG `<linearGradient>` from the project's CSS variables and apply it via `stroke="url(#theme-gradient)"`. Do not hallucinate raw SVGs.
   ```css
   @theme {
     --gradient-primary: linear-gradient(135deg, var(--g1) 0%, var(--g2) 34%, var(--g3) 68%, var(--g4) 100%);
   }
   ```
2. **Single-Layer Glassmorphism**: Use one system-wide blur (`backdrop-filter: blur(var(--glass-blur)) saturate(180%)` — `20px` light / `24px` dark), token-tinted `--glass-bg` (`color-mix(in oklch, ...)`), consistent `1px` `--glass-border`, `inset 0 1px 0` `--glass-highlight`, `@supports not (backdrop-filter: blur(1px))` solid fallback, zero glass-on-glass stacking, zero colored glow/neon outline, and verified WCAG AA `>= 4.5:1` contrast against the worst-case gradient stop.
3. **Typography**: Use tracking (letter-spacing) tight on headers (`tracking-tight`) and relaxed leading on body (`leading-relaxed`). Use font-weights deliberately (`font-medium`, `font-semibold`).
4. **Shadows**: Use soft, high-fidelity light shadows.
   ```html
   <div class="shadow-2xl shadow-zinc-300/50 border border-zinc-200/80">
   ```

## Utility-First Conventions

Order classes consistently:
`layout` → `sizing` → `spacing` → `typography` → `color` → `border` → `effects` → `state` → `responsive`

Example:
```html
<button class="inline-flex h-10 items-center justify-center rounded-lg px-4 text-sm font-medium bg-brand text-white shadow-md transition-all duration-300 hover:scale-105 hover:bg-brand/90 hover:shadow-brand/50 focus-visible:ring-2 focus-visible:ring-brand disabled:pointer-events-none disabled:opacity-50">
  Save
</button>
```

## Responsive Layout & Semantic Light Mode Colors

- **No Hardcoded Dark Backgrounds / Borders**: You MUST use semantic theme-aware utilities:
  - Backgrounds: `bg-surface` (base page background) and `bg-surface-elevated` (cards, headers, menus).
  - Texts: `text-text-primary` (headings, body) and `text-text-secondary` (subtitles, helper text).
  - Borders: `border-border-subtle` (soft card and divider borders).
  - NEVER use hardcoded slate/zinc dark backgrounds (`bg-zinc-950`, `bg-black`, `text-white`, `border-white/10`) unless it is a specific, theme-invariant dark element (like a dark footer).
- **Mobile-first**: Base classes target mobile screens, while prefixes (`md:`, `lg:`) override for desktop.
- **Mobile Navigation**: Navigation is a design decision. A labeled menu, inline links, a pinned bottom bar, or a dock are all valid. When a pinned bottom bar fits the brief, define it in the root layout with content clearance (`pb-20`) so nothing is obscured. Never ship an unlabeled hamburger as the only way to reach primary navigation.
- Use container queries for reusable cards/components that depend on parent width.
- Prefer `grid` for page layout and `flex` for local alignment.

```tsx
<section className="@container rounded-card border border-border-subtle p-4 md:p-6 bg-surface-elevated">
  <div className="grid gap-4 @md:grid-cols-2 @xl:grid-cols-3">
    <!-- Grid items -->
  </div>
</section>
```

## Component Styling (CSS extraction)

For repeated non-component utilities, use `@utility`:

```css
@utility gradient-text {
  background-image: var(--grad-mesh);
  background-clip: text;
  color: transparent;
}

@utility glass-panel {
  background: linear-gradient(145deg, var(--glass-bg), color-mix(in oklch, var(--bg) 62%, transparent));
  backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(180%);
  border: 1px solid var(--glass-border);
  box-shadow: var(--glass-highlight);
  border-radius: var(--radius-card);
}

@supports not (backdrop-filter: blur(1px)) {
  .glass-panel {
    background: color-mix(in oklch, var(--bg) 92%, var(--g1));
  }
}
```

## Animations and Transitions

- Use 150-300ms for micro-interactions (`duration-300`) and 300-500ms for larger entrances.
- Prefer `transform` and `opacity` animations driven by JS (`motion/react`, `motion-v`, `svelte/motion`, `motion` JS API, WAAPI, RAF, or Three.js/WebGL; CSS is supporting only — never CSS-only `:hover` or `transition:` alone).
- Respect `prefers-reduced-motion`:
  ```html
  <div class="motion-reduce:transition-none motion-reduce:transform-none">
  ```
- **3D Modals & Carousels (JS-Driven)**: Drive modal, popup, and carousel depth (`perspective(1200px)`, `rotateX`, `rotateY`, `scale`, `translateZ`) via `motion` spring physics, `AnimatePresence`, WAAPI, or Three.js/WebGL with `prefers-reduced-motion` fallbacks and deterministic lifecycle cleanup.
- **Alert Dialogs (SweetAlert2)**: For all system alerts, warnings, and simple confirmation dialogs, ALWAYS use `sweetalert2` (or its framework wrapper like `sweetalert2-react-content`). You MUST customize the SweetAlert2 popup to use a 3D animation entrance (via `showClass` and CSS transforms) and apply the active theme's gradient (`var(--gradient-primary)`) to its confirm buttons and borders.

## Output Conventions for the Jonin

When asked to style or build a UI component, provide:
1. Complete component markup with all Tailwind classes.
2. The exact CSS snippet for `globals.css` or `app.css` if custom `@theme` tokens or `@utility` classes are needed.
3. Hover, focus, and disabled states explicitly handled.
4. Mobile-first responsive breakpoints handled.

## Dark Mode Contrast Overrides & Dynamic Icon Gradients

To resolve low contrast issues in dark mode across multiple gradient-themed designs, follow these rules:

1. **Dynamic Icon Gradients**:
   Instead of using hardcoded gold colors in global SVG icon gradients, define stop-colors to inherit from the active CSS variables (e.g. `--color-primary-start` and `--color-primary-end`):
   ```xml
   <svg width="0" height="0" class="absolute pointer-events-none select-none">
     <defs>
       <linearGradient id="gold-gradient" x1="0%" y1="0%" x2="100%" y2="100%">
         <stop offset="0%" stop-color="var(--color-primary-start)" />
         <stop offset="100%" stop-color="var(--color-primary-end)" />
       </linearGradient>
     </defs>
   </svg>
   ```

2. **Analogous OKLCH Dark Mode Contrast Overrides in CSS**:
   Define `[data-theme="dark"]` overrides using the **same analogous OKLCH hue family** (`C <= 0.10`, monotonic lightness steps `>= 0.12`, tinted non-`#000` `--bg`, `--glass-blur: 24px`) — never introduce banned `234°–355°` hues, neon cyan (`C > 0.14`), electric lime, `#3B82F6`, or `orange->pink`/`teal->purple` jumps:
   ```css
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
     --color-primary-start: var(--g1);
     --color-primary-end: var(--g4);
   }
   ```
```
