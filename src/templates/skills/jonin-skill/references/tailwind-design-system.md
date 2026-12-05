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
  /* Shared Base */
  --color-surface: #fafafa;
  --color-surface-elevated: #ffffff;
  --color-text-primary: #18181b;
  --color-text-secondary: #52525b;
  --font-sans: "Inter", "Outfit", ui-sans-serif, system-ui, sans-serif;
  --font-display: "Clash Display", ui-sans-serif, system-ui, sans-serif;
  --radius-card: 1.5rem;

  --color-brand: #4f46e5;   /* replace with the brief's brand color */
  --color-brand-foreground: #ffffff;
  --color-accent: #06b6d4;
  --grad-1: #4f46e5;
  --grad-2: #8b5cf6;
  --grad-3: #ec4899;
  --grad-4: #06b6d4;
  --gradient-primary: linear-gradient(135deg, var(--grad-1) 0%, var(--grad-2) 34%, var(--grad-3) 68%, var(--grad-4) 100%);
  --gradient-ambient: radial-gradient(circle at 14% 18%, color-mix(in srgb, var(--grad-1) 24%, transparent) 0%, transparent 48%), radial-gradient(circle at 86% 16%, color-mix(in srgb, var(--grad-2) 22%, transparent) 0%, transparent 46%), radial-gradient(circle at 78% 82%, color-mix(in srgb, var(--grad-3) 20%, transparent) 0%, transparent 52%), radial-gradient(circle at 18% 84%, color-mix(in srgb, var(--grad-4) 22%, transparent) 0%, transparent 50%);
  --color-glow: rgba(79, 70, 229, 0.15);
  --color-glow-accent: rgba(6, 182, 212, 0.1);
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
     --gradient-primary: linear-gradient(135deg, #f59e0b 0%, #ec4899 34%, #6366f1 68%, #14b8a6 100%);
   }
   ```
2. **Full Glassmorphism**: Use layered frosted glass (`bg-white/70 backdrop-blur-xl backdrop-saturate-150 border border-white/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_16px_40px_rgba(0,0,0,0.2)]`) with verified WCAG AA `>= 4.5:1` contrast.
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
@utility neon-text {
  color: var(--color-brand);
  text-shadow: 0 0 1rem color-mix(in srgb, var(--color-brand), transparent 50%);
}

@utility glass-panel {
  background: linear-gradient(145deg, rgba(18, 15, 16, 0.68), rgba(12, 10, 10, 0.56));
  backdrop-filter: blur(18px) saturate(180%);
  -webkit-backdrop-filter: blur(18px) saturate(180%);
  border: 1px solid rgba(244, 239, 236, 0.18);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 16px 40px rgba(0, 0, 0, 0.28);
  border-radius: var(--radius-card);
}
```

## Animations and Transitions

- Use 150-300ms for micro-interactions (`duration-300`) and 300-500ms for larger entrances.
- Prefer `transform` and `opacity` animations over animating width/height/layout.
- Respect `prefers-reduced-motion`:
  ```html
  <div class="transition-all duration-300 hover:-translate-y-1 motion-reduce:transition-none motion-reduce:hover:translate-y-0">
  ```
- **3D Modals & Carousels (MANDATORY)**: All modals, popups, and carousels MUST use 3D animations (e.g., flipping, tilting, depth scaling) to feel immersive. However, performance must not drop. Achieve this exclusively using native CSS 3D transforms (`perspective`, `rotateX`, `rotateY`, `scale`, `translateZ`) combined with `will-change: transform`. Do not use heavy JS physics for basic entrances. Example: a modal entrance should use `scale-95 rotate-x-12 opacity-0` transitioning to `scale-100 rotate-x-0 opacity-100` with `duration-500 ease-out`.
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

2. **Contrast Theme Overrides in CSS**:
   Define specific overrides under `.dark` and combination rules (like `html.dark.theme-nebula`) to supply brighter/lighter variants of primary and accent colors specifically when dark mode is enabled:
   ```css
   .dark {
     --color-primary-start: #e2cfa7; /* Brighter gold variant */
     --color-primary-end: #b29168;
     --color-primary-glow: rgba(226, 207, 167, 0.2);
   }
   html.dark.theme-nebula {
     --color-gold-400: #c084fc; /* High contrast bright purple */
     --color-gold-500: #8b5cf6;
     --color-gold-600: #60a5fa;
     --color-primary-start: #c084fc;
     --color-primary-end: #60a5fa;
   }
   html.dark.theme-aurora {
     --color-gold-400: #34d399; /* High contrast bright teal */
     --color-gold-500: #10b981;
     --color-gold-600: #22d3ee;
     --color-primary-start: #34d399;
     --color-primary-end: #22d3ee;
   }
   html.dark.theme-sunset {
     --color-gold-400: #fb7185; /* High contrast bright rose */
/* ... (omitted) ... */

   html.dark.theme-ocean {
     --color-gold-400: #60a5fa; /* High contrast bright blue */
     --color-gold-500: #3b82f6;
     --color-gold-600: #2dd4bf;
     --color-primary-start: #60a5fa;
     --color-primary-end: #2dd4bf;
   }
   html.dark.theme-forest {
     --color-gold-400: #4ade80; /* High contrast bright green */
     --color-gold-500: #22c55e;
     --color-gold-600: #34d399;
     --color-primary-start: #4ade80;
     --color-primary-end: #34d399;
   }
   html.dark.theme-volcano {
     --color-gold-400: #f87171; /* High contrast bright red */
     --color-gold-500: #ef4444;
     --color-gold-600: #fb923c;
     --color-primary-start: #f87171;
     --color-primary-end: #fb923c;
   }
   html.dark.theme-sakura {
     --color-gold-400: #f472b6; /* High contrast bright pink */
     --color-gold-500: #ec4899;
     --color-gold-600: #fb7185;
     --color-primary-start: #f472b6;
     --color-primary-end: #fb7185;
   }
   html.dark.theme-cyberpunk {
     --color-gold-400: #f472b6; /* High contrast bright magenta */
     --color-gold-500: #d946ef;
     --color-gold-600: #a78bfa;
     --color-primary-start: #f472b6;
     --color-primary-end: #a78bfa;
   }
   html.dark.theme-midnight {
     --color-gold-400: #818cf8; /* High contrast bright indigo */
     --color-gold-500: #6366f1;
     --color-gold-600: #94a3b8;
     --color-primary-start: #818cf8;
     --color-primary-end: #94a3b8;
   }
   html.dark.theme-gold {
     --color-gold-400: #fbbf24; /* High contrast bright amber */
     --color-gold-500: #f59e0b;
     --color-gold-600: #fde047;
     --color-primary-start: #fbbf24;
     --color-primary-end: #fde047;
   }
```
