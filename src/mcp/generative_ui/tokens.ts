'use strict';

/**
 * Konoha Generative UI design tokens and Phosphor icon catalog.
 * Reads Konoha's existing UNIFIED_MODERN_UI_TOKENS and seeded 4-color gradient
 * generator without modifying build_spec_common.ts.
 */

import * as buildSpecCommon from '../build_spec_common';

export const KUI_ICON_NAMES = [
  'sparkle',
  'chart-line-up',
  'lightning',
  'shield-check',
  'stack',
  'compass',
  'pulse',
  'rocket',
  'terminal-window',
  'layers',
  'check-circle',
  'warning',
  'info',
  'arrow-right',
  'globe',
  'cube',
  'sliders',
  'eye'
] as const;

export type KuiIconName = (typeof KUI_ICON_NAMES)[number];

export interface PhosphorIconSpec {
  readonly key: KuiIconName;
  readonly componentName: string;
  readonly webClass: string;
  readonly svgPath: string;
}

export const PHOSPHOR_ICON_SPECS: Record<KuiIconName, PhosphorIconSpec> = {
  sparkle: {
    key: 'sparkle',
    componentName: 'Sparkle',
    webClass: 'ph ph-sparkle',
    svgPath: 'M128 24l24 64 64 24-64 24-24 64-24-64-64-24 64-24 24-64z'
  },
  'chart-line-up': {
    key: 'chart-line-up',
    componentName: 'ChartLineUp',
    webClass: 'ph ph-chart-line-up',
    svgPath: 'M224 208H32V48M208 64l-72 72-40-40-64 64M208 112V64h-48'
  },
  lightning: {
    key: 'lightning',
    componentName: 'Lightning',
    webClass: 'ph ph-lightning',
    svgPath: 'M160 16L48 144h64l-16 96 112-128h-64l16-96z'
  },
  'shield-check': {
    key: 'shield-check',
    componentName: 'ShieldCheck',
    webClass: 'ph ph-shield-check',
    svgPath: 'M40 56h176v64c0 64-88 104-88 104S40 184 40 120V56zm56 72l24 24 44-44'
  },
  stack: {
    key: 'stack',
    componentName: 'Stack',
    webClass: 'ph ph-stack',
    svgPath: 'M32 80l96-48 96 48-96 48-96-48zm0 48l96 48 96-48M32 176l96 48 96-48'
  },
  compass: {
    key: 'compass',
    componentName: 'Compass',
    webClass: 'ph ph-compass',
    svgPath: 'M128 24a104 104 0 1 0 0 208 104 104 0 0 0 0-208zm40 64l-24 56-56 24 24-56 56-24z'
  },
  pulse: {
    key: 'pulse',
    componentName: 'Pulse',
    webClass: 'ph ph-pulse',
    svgPath: 'M24 128h40l24-64 48 128 24-64h72'
  },
  rocket: {
    key: 'rocket',
    componentName: 'Rocket',
    webClass: 'ph ph-rocket',
    svgPath: 'M160 32c32 0 64 32 64 64-24 40-56 72-96 96l-48-48c24-40 56-72 80-112zM64 160l-24 56 56-24'
  },
  'terminal-window': {
    key: 'terminal-window',
    componentName: 'TerminalWindow',
    webClass: 'ph ph-terminal-window',
    svgPath: 'M32 48h192v160H32V48zm40 48l32 32-32 32m56 0h48'
  },
  layers: {
    key: 'layers',
    componentName: 'Layers',
    webClass: 'ph ph-stack-simple',
    svgPath: 'M24 96l104-48 104 48-104 48L24 96zm0 48l104 48 104-48'
  },
  'check-circle': {
    key: 'check-circle',
    componentName: 'CheckCircle',
    webClass: 'ph ph-check-circle',
    svgPath: 'M128 24a104 104 0 1 0 0 208 104 104 0 0 0 0-208zm-40 108l28 28 56-56'
  },
  warning: {
    key: 'warning',
    componentName: 'Warning',
    webClass: 'ph ph-warning',
    svgPath: 'M128 32L24 208h208L128 32zm0 64v56m0 28h.01'
  },
  info: {
    key: 'info',
    componentName: 'Info',
    webClass: 'ph ph-info',
    svgPath: 'M128 24a104 104 0 1 0 0 208 104 104 0 0 0 0-208zm0 56h.01M128 112v64'
  },
  'arrow-right': {
    key: 'arrow-right',
    componentName: 'ArrowRight',
    webClass: 'ph ph-arrow-right',
    svgPath: 'M40 128h176m-56-56l56 56-56 56'
  },
  globe: {
    key: 'globe',
    componentName: 'Globe',
    webClass: 'ph ph-globe',
    svgPath: 'M128 24a104 104 0 1 0 0 208 104 104 0 0 0 0-208zM24 128h208M128 24c32 32 32 176 0 208m0-208c-32 32-32 176 0 208'
  },
  cube: {
    key: 'cube',
    componentName: 'Cube',
    webClass: 'ph ph-cube',
    svgPath: 'M128 24l88 48v112l-88 48-88-48V72l88-48zm0 96l88-48M128 120v112M128 120L40 72'
  },
  sliders: {
    key: 'sliders',
    componentName: 'Sliders',
    webClass: 'ph ph-sliders',
    svgPath: 'M40 80h176M40 176h176M96 56v48m64 48v48'
  },
  eye: {
    key: 'eye',
    componentName: 'Eye',
    webClass: 'ph ph-eye',
    svgPath: 'M16 128s48-72 112-72 112 72 112 72-48 72-112 72S16 128 16 128zm112-24a24 24 0 1 0 0 48 24 24 0 0 0 0-48z'
  }
};

export interface GenerativeUiThemeTokens {
  seed: string;
  theme: 'dark' | 'light';
  colors: [string, string, string, string];
  cssVariables: Record<string, string>;
  cssStylesheet: string;
}

export function buildGenerativeUiThemeTokens(
  seed = 'konoha-runtime-ui',
  theme: 'dark' | 'light' = 'dark'
): GenerativeUiThemeTokens {
  const cleanSeed = String(seed || 'konoha-runtime-ui').slice(0, 64);
  const palette = buildSpecCommon.generateRandomGradientPalette(cleanSeed);
  const tokens = buildSpecCommon.UNIFIED_MODERN_UI_TOKENS;
  const isDark = theme !== 'light';
  const mode = isDark ? palette.dark : palette.light;
  const bgCanvas = mode.bg;
  const fgPrimary = mode.text;
  const fgMuted = `color-mix(in srgb, ${mode.text} ${isDark ? 72 : 68}%, ${mode.bg})`;
  const bgGlass = mode.glassBg;
  const borderHairline = mode.glassBorder;
  const glassSpecular = `inset 0 1px 0 ${mode.glassHighlight}, 0 14px 36px color-mix(in srgb, ${mode.bg} 78%, transparent)`;
  const darkSpecular = `inset 0 1px 0 ${palette.dark.glassHighlight}, 0 16px 40px color-mix(in srgb, ${palette.dark.bg} 76%, transparent)`;

  const headerScrolledBg = mode.headerScrolledBg;
  const headerScrolledFg = mode.headerScrolledFg;
  const cssVariables: Record<string, string> = {
    ...palette.css_variables,
    '--bg-canvas': bgCanvas,
    '--fg-primary': fgPrimary,
    '--fg-muted': fgMuted,
    '--bg-glass': bgGlass,
    '--border-hairline': borderHairline,
    '--glass-blur': mode.glassBlur,
    '--glass-highlight': mode.glassHighlight,
    '--glass-specular': glassSpecular,
    '--header-scrolled-bg': headerScrolledBg,
    '--header-scrolled-fg': headerScrolledFg
  };

  const cssStylesheet = [
    palette.css_tokens_block,
    `:root, [data-theme="${isDark ? 'dark' : 'light'}"] {`,
    `  --g1: ${mode.colors[0]}; --g2: ${mode.colors[1]}; --g3: ${mode.colors[2]}; --g4: ${mode.colors[3]};`,
    `  --bg: ${bgCanvas}; --text: ${fgPrimary};`,
    `  --bg-canvas: ${bgCanvas};`,
    `  --fg-primary: ${fgPrimary};`,
    `  --fg-muted: ${fgMuted};`,
    `  --bg-glass: ${bgGlass};`,
    `  --border-hairline: ${borderHairline};`,
    `  --glass-blur: ${mode.glassBlur};`,
    `  --glass-highlight: ${mode.glassHighlight};`,
    `  --glass-specular: ${glassSpecular};`,
    `  --header-scrolled-bg: ${headerScrolledBg};`,
    `  --header-scrolled-fg: ${headerScrolledFg};`,
    `}`,
    `@media (prefers-color-scheme: dark) {`,
    `  :root:not([data-theme="light"]) {`,
    `    --bg-canvas: ${palette.dark.bg};`,
    `    --fg-primary: ${palette.dark.text};`,
    `    --fg-muted: color-mix(in srgb, ${palette.dark.text} 72%, ${palette.dark.bg});`,
    `    --bg-glass: ${palette.dark.glassBg};`,
    `    --border-hairline: ${palette.dark.glassBorder};`,
    `    --glass-blur: ${palette.dark.glassBlur};`,
    `    --glass-highlight: ${palette.dark.glassHighlight};`,
    `    --glass-specular: ${darkSpecular};`,
    `    --header-scrolled-bg: ${palette.dark.headerScrolledBg};`,
    `    --header-scrolled-fg: ${palette.dark.headerScrolledFg};`,
    `  }`,
    `}`,
    `.kui-root {`,
    `  background-color: var(--bg-canvas);`,
    `  background-image: var(--grad-mesh);`,
    `  color: var(--fg-primary);`,
    `  font-family: system-ui, -apple-system, sans-serif;`,
    `}`,
    `.kui-scroll-progress {`,
    `  position: fixed; inset: 0 0 auto 0; height: 3px; z-index: 60;`,
    `  background: var(--grad-mesh); transform-origin: left center;`,
    `}`,
    `.kui-glass {`,
    `  background: linear-gradient(145deg, var(--bg-glass), color-mix(in srgb, var(--bg-canvas) 62%, transparent)), var(--grad-ambient);`,
    `  ${tokens.glass_surface};`,
    `  -webkit-${tokens.glass_surface};`,
    `  border: 1px solid var(--border-hairline);`,
    `  box-shadow: var(--glass-specular);`,
    `  border-radius: 18px;`,
    `  transition: transform 280ms cubic-bezier(0.16, 1, 0.3, 1), border-color 280ms ease;`,
    `}`,
    `.kui-hero-stage { width: 100%; border-radius: 0; border: 0; perspective: 1200px; transform-style: preserve-3d; overflow: hidden; }`,
    `.kui-slides { position: relative; perspective: 1200px; transform-style: preserve-3d; }`,
    `.kui-slide { width: 100%; }`,
    `.kui-carousel-controls { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; }`,
    `.kui-dots { display: flex; align-items: center; gap: 8px; }`,
    `.kui-dot { width: 28px; height: 10px; border-radius: 999px; border: 1px solid var(--border-hairline); background: var(--bg-glass); cursor: pointer; }`,
    `.kui-dot[aria-selected="true"] { background: var(--grad-mesh); }`,
    `.kui-ctrl-btn { min-width: 44px; min-height: 44px; padding: 0 12px; border-radius: 12px; background: var(--bg-glass); ${tokens.glass_surface}; border: 1px solid var(--border-hairline); box-shadow: var(--glass-specular); color: var(--fg-primary); cursor: pointer; }`,
    `.kui-header-scrolled { background: var(--header-scrolled-bg); color: var(--header-scrolled-fg); ${tokens.glass_surface}; border-bottom: 1px solid var(--border-hairline); }`,
    `.kui-nav-pill { position: relative; min-height: 44px; font-size: 15px; display: inline-flex; align-items: center; gap: 8px; padding: 0 14px; border-radius: 999px; border: 1px solid var(--border-hairline); background: var(--bg-glass); ${tokens.glass_surface}; box-shadow: var(--glass-specular); color: var(--fg-primary); }`,
    `.kui-nav-pill-active { position: absolute; inset: 0; border-radius: inherit; background: var(--grad-mesh); opacity: 0.22; pointer-events: none; }`,
    `.kui-drag-target { touch-action: none; }`,
    `[data-bottom-dock] { position: fixed; left: 50%; transform: translateX(-50%); bottom: calc(12px + env(safe-area-inset-bottom)); z-index: 65; display: flex; gap: 8px; padding: 6px 10px; border-radius: 999px; background: var(--bg-glass); ${tokens.glass_surface}; border: 1px solid var(--border-hairline); box-shadow: var(--glass-specular); }`,
    `@supports not (backdrop-filter: blur(1px)) { .kui-glass, .kui-ctrl-btn, .kui-header-scrolled, .kui-nav-pill, [data-bottom-dock] { background: var(--bg-canvas); } }`,
    `@media (min-width: 768px) { [data-bottom-dock] { display: none; } }`,
    `@media (prefers-reduced-motion: reduce) { .kui-root * { animation: none !important; transition: none !important; } }`
  ].join('\n');

  return {
    seed: cleanSeed,
    theme: isDark ? 'dark' : 'light',
    colors: palette.colors,
    cssVariables,
    cssStylesheet
  };
}
