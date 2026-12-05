export interface ThemeSurfaceTokens {
  bg: string;
  surface: string;
  surfaceHover: string;
  surfaceActive?: string;
  border: string;
  text: string;
  textMuted: string;
  cardBg: string;
  cardBorder: string;
}

export interface ThemeDefinition {
  id: string;
  name?: string;
  color: string;
  accent: string;
  glow: string;
  gradient?: string[];
  rasengan?: {
    light: string[];
    dark: string[];
  };
  light: ThemeSurfaceTokens;
  dark: ThemeSurfaceTokens;
}

function hexToRgb(hex: string) {
  const clean = String(hex || '').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
  const value = Number.parseInt(full, 16);
  if (!Number.isFinite(value)) return null;
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

function luminance(hex: string) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

export function contrastRatio(a: string, b: string) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function readableAccent(found: ThemeDefinition, tokens: ThemeSurfaceTokens, isDark: boolean) {
  const candidates = isDark
    ? [found.accent, found.color, found.gradient?.[3], found.gradient?.[2]]
    : [found.color, found.gradient?.[2], found.gradient?.[1], tokens.text];
  for (const candidate of candidates) {
    if (candidate && contrastRatio(candidate, tokens.surface) >= 4.5) return candidate;
  }
  for (const candidate of candidates) {
    if (candidate && contrastRatio(candidate, tokens.surface) >= 3) return candidate;
  }
  return tokens.text;
}

export function computeGlassTokens(found: ThemeDefinition, tokens: ThemeSurfaceTokens, isDark: boolean) {
  const ratio = contrastRatio(tokens.text, tokens.surface);
  const overlayOpacity = ratio >= 7 ? (isDark ? '90%' : '92%') : (isDark ? '94%' : '96%');
  const dockOpacity = ratio >= 7 ? (isDark ? '88%' : '91%') : (isDark ? '93%' : '95%');
  const accent = found.gradient?.[0] || found.color;
  const accent2 = found.gradient?.[1] || found.accent;
  return {
    overlayBg: `color-mix(in srgb, ${tokens.surface} ${overlayOpacity}, transparent)`,
    overlayBorder: `color-mix(in srgb, ${accent} ${isDark ? '42%' : '32%'}, ${tokens.border})`,
    dockBg: `color-mix(in srgb, ${tokens.surface} ${dockOpacity}, transparent)`,
    dockBorder: `color-mix(in srgb, ${accent2} ${isDark ? '44%' : '36%'}, ${tokens.border})`,
    contrast: Number(ratio.toFixed(2))
  };
}

export function computeGaugeTokens(found: ThemeDefinition, tokens: ThemeSurfaceTokens, isDark: boolean) {
  if (isDark) {
    const gaugeTrack = `color-mix(in srgb, ${tokens.border} 20%, rgba(255, 255, 255, 0.58))`;
    const arcCandidates = [found.accent, found.gradient?.[3], found.color, found.gradient?.[2], '#38bdf8'].filter((c): c is string => Boolean(c));
    const gaugeArcStart = arcCandidates.find(c => contrastRatio(c, tokens.surface) >= 3.5) || found.accent || '#38bdf8';
    const gaugeArcEnd = found.accent || found.gradient?.[3] || '#36dfff';
    return { gaugeTrack, gaugeArcStart, gaugeArcEnd };
  }
  const gaugeTrack = `color-mix(in srgb, ${tokens.border} 20%, #475569)`;
  const arcCandidates = [found.color, found.gradient?.[1], found.gradient?.[0], '#0f172a'].filter((c): c is string => Boolean(c));
  const gaugeArcStart = arcCandidates.find(c => contrastRatio(c, '#ffffff') >= 3.5) || found.color || '#0284c7';
  const gaugeArcEnd = found.gradient?.[0] || found.color || '#0369a1';
  return { gaugeTrack, gaugeArcStart, gaugeArcEnd };
}

function applyDomClasses(found: ThemeDefinition, currentMode: string, isDark: boolean) {
  const root = document.documentElement;
  root.setAttribute('data-theme', found.id);
  root.setAttribute('data-mode', currentMode);

  if (isDark) {
    root.classList.add('theme-dark');
    root.classList.remove('theme-light');
  } else {
    root.classList.add('theme-light');
    root.classList.remove('theme-dark');
  }
}

function applyBaseSurfaceTokens(found: ThemeDefinition, tokens: ThemeSurfaceTokens, isDark: boolean) {
  const root = document.documentElement;
  root.style.setProperty('--color-primary', found.color);
  root.style.setProperty('--color-accent', found.accent);
  root.style.setProperty('--color-primary-glow', found.glow);
  root.style.setProperty('--color-bg', tokens.bg);
  root.style.setProperty('--color-surface', tokens.surface);
  root.style.setProperty('--color-surface-hover', tokens.surfaceHover);
  root.style.setProperty('--color-border', tokens.border);
  root.style.setProperty('--color-text', tokens.text);
  root.style.setProperty('--color-text-muted', tokens.textMuted);
  root.style.setProperty('--color-card-bg', tokens.cardBg);
  root.style.setProperty('--color-card-border', tokens.cardBorder);

  root.style.setProperty('--theme-bg', tokens.bg);
  root.style.setProperty('--theme-surface', tokens.surface);
  root.style.setProperty('--theme-surface-glass', `color-mix(in srgb, ${tokens.surface} ${isDark ? '94%' : '96%'}, transparent)`);
  root.style.setProperty('--theme-surface-raised', tokens.cardBg);
  root.style.setProperty('--theme-surface-hover', tokens.surfaceHover);
  root.style.setProperty('--theme-surface-active', tokens.surfaceActive || tokens.surfaceHover);
  root.style.setProperty('--theme-overlay', isDark ? 'rgba(0, 0, 0, 0.7)' : 'rgba(15, 23, 42, 0.4)');
  root.style.setProperty('--theme-text', tokens.text);
  root.style.setProperty('--theme-text-secondary', tokens.textMuted);
  root.style.setProperty('--theme-text-muted', tokens.textMuted);
  root.style.setProperty('--theme-muted', tokens.textMuted);
  root.style.setProperty('--theme-text-disabled', isDark ? '#94a3b8' : '#64748b');
  root.style.setProperty('--theme-text-inverse', isDark ? '#0f172a' : '#ffffff');
  root.style.setProperty('--theme-border', tokens.border);
  root.style.setProperty('--theme-border-strong', isDark ? 'rgba(255, 255, 255, 0.2)' : 'rgba(0, 0, 0, 0.25)');
  root.style.setProperty('--theme-border-subtle', `color-mix(in srgb, ${tokens.border} 55%, ${tokens.surface})`);
  root.style.setProperty('--theme-border-hover', `color-mix(in srgb, ${tokens.border} 70%, ${tokens.textMuted})`);
  root.style.setProperty('--theme-focus', readableAccent(found, tokens, isDark));
  root.style.setProperty('--theme-link', isDark ? found.accent : found.color);
  root.style.setProperty('--theme-selection', isDark ? 'rgba(56, 189, 248, 0.3)' : 'rgba(2, 132, 199, 0.2)');
  root.style.setProperty('--theme-success', '#10b981');
  root.style.setProperty('--theme-warning', '#f59e0b');
  root.style.setProperty('--theme-danger', '#ef4444');
  root.style.setProperty('--theme-info', '#0ea5e9');
}

function applyGradientPalette(found: ThemeDefinition, tokens: ThemeSurfaceTokens, isDark: boolean) {
  if (!found.gradient || found.gradient.length < 4) return;
  const root = document.documentElement;
  const [g1, g2, g3, g4] = found.gradient;
  root.style.setProperty('--gradient-1', g1);
  root.style.setProperty('--gradient-2', g2);
  root.style.setProperty('--gradient-3', g3);
  root.style.setProperty('--gradient-4', g4);
  root.style.setProperty('--theme-gradient-1', g1);
  root.style.setProperty('--theme-gradient-2', g2);
  root.style.setProperty('--theme-gradient-3', g3);
  root.style.setProperty('--theme-gradient-4', g4);

  const rasenganStops = found.rasengan
    ? (isDark ? found.rasengan.dark : found.rasengan.light)
    : [g1, g2, g3, g4];
  root.style.setProperty('--rasengan-1', rasenganStops[0]);
  root.style.setProperty('--rasengan-2', rasenganStops[1]);
  root.style.setProperty('--rasengan-3', rasenganStops[2]);
  root.style.setProperty('--rasengan-4', rasenganStops[3]);
  root.style.setProperty('--bg-login', isDark ? tokens.bg : '#ffffff');

  root.style.setProperty('--theme-grad-1', g1);
  root.style.setProperty('--theme-grad-2', g2);
  root.style.setProperty('--theme-grad-3', g3);
  root.style.setProperty('--theme-grad-4', g4);
  root.style.setProperty('--gradient', `linear-gradient(135deg, ${g1} 0%, ${g2} 33%, ${g3} 66%, ${g4} 100%)`);
  root.style.setProperty('--theme-gradient', `linear-gradient(135deg, ${g1} 0%, ${g2} 33%, ${g3} 66%, ${g4} 100%)`);
  root.style.setProperty('--theme-glow', found.glow);
  root.style.setProperty('--theme-4gradient', `linear-gradient(135deg, ${g1} 0%, ${g2} 33%, ${g3} 66%, ${g4} 100%)`);
  root.style.setProperty('--theme-4gradient-bar', `linear-gradient(90deg, ${g1}, ${g2}, ${g3}, ${g4})`);
  root.style.setProperty('--theme-4gradient-subtle', `linear-gradient(135deg, ${g1}22 0%, ${g2}22 33%, ${g3}22 66%, ${g4}22 100%)`);

  const glassTint = isDark
    ? `linear-gradient(135deg, color-mix(in srgb, ${g1} 14%, transparent) 0%, transparent 45%, color-mix(in srgb, ${found.accent} 14%, transparent) 100%)`
    : `linear-gradient(135deg, color-mix(in srgb, ${g1} 7%, transparent) 0%, transparent 45%, color-mix(in srgb, ${found.accent} 7%, transparent) 100%)`;
  root.style.setProperty('--glass-tint', glassTint);

  const claySurface = isDark ? '#262b33' : '#f3f6f9';
  const clayTop = isDark ? '#2e343d' : '#f8fafc';
  const clayBottom = isDark ? '#22272f' : '#edf1f5';
  const clayCanvas = isDark ? '#1e222a' : '#dfe5ec';

  root.style.setProperty(
    '--theme-sidebar-bg',
    `linear-gradient(180deg, color-mix(in srgb, ${g1} ${isDark ? '6%' : '4%'}, ${clayTop}) 0%, ${claySurface} 48%, color-mix(in srgb, ${g4} ${isDark ? '7%' : '4%'}, ${clayBottom}) 100%)`
  );
  root.style.setProperty(
    '--theme-sidebar-header-bg',
    `linear-gradient(180deg, color-mix(in srgb, ${g1} ${isDark ? '8%' : '5%'}, ${clayTop}) 0%, ${claySurface} 100%)`
  );
  root.style.setProperty(
    '--theme-sidebar-footer-bg',
    `linear-gradient(180deg, ${claySurface} 0%, color-mix(in srgb, ${g4} ${isDark ? '8%' : '5%'}, ${clayBottom}) 100%)`
  );
  root.style.setProperty(
    '--theme-header-bg',
    `color-mix(in srgb, ${clayCanvas} ${isDark ? '86%' : '84%'}, transparent)`
  );

  root.style.setProperty('--theme-btn-3d-bg', `linear-gradient(135deg, ${g1} 0%, ${g2} 33%, ${g3} 66%, ${g4} 100%)`);
  root.style.setProperty(
    '--theme-btn-3d-shadow',
    `0 4px 0 color-mix(in srgb, ${g1} 70%, #0b0e14), 0 10px 22px -4px color-mix(in srgb, ${g2} ${isDark ? '52%' : '38%'}, transparent), inset 0 1px 0 rgba(255, 255, 255, ${isDark ? '0.32' : '0.45'})`
  );
  root.style.setProperty(
    '--theme-btn-3d-hover-shadow',
    `0 6px 0 color-mix(in srgb, ${g1} 70%, #0b0e14), 0 14px 28px -4px color-mix(in srgb, ${g2} ${isDark ? '64%' : '48%'}, transparent), inset 0 1.5px 0 rgba(255, 255, 255, ${isDark ? '0.42' : '0.6'})`
  );

  root.style.setProperty('--theme-modal-border', `color-mix(in srgb, ${g1} ${isDark ? '34%' : '26%'}, ${tokens.border})`);
  root.style.setProperty(
    '--theme-modal-shadow',
    isDark
      ? `0 0 3px rgba(0, 0, 0, 0.36), -6px -6px 14px rgba(255, 255, 255, 0.05), 14px 20px 44px rgba(0, 0, 0, 0.68), inset 0 1px 0 rgba(255, 255, 255, 0.1)`
      : `0 0 3px rgba(31, 39, 51, 0.10), -6px -6px 14px rgba(255, 255, 255, 0.78), 14px 20px 44px rgba(31, 39, 51, 0.22), inset 0 1px 0 rgba(255, 255, 255, 1)`
  );

  root.style.setProperty('--theme-badge-subtle-bg', `linear-gradient(135deg, color-mix(in srgb, ${g1} ${isDark ? '18%' : '11%'}, ${claySurface}) 0%, color-mix(in srgb, ${g3} ${isDark ? '14%' : '8%'}, ${claySurface}) 100%)`);
  root.style.setProperty('--theme-badge-subtle-border', `color-mix(in srgb, ${g1} ${isDark ? '36%' : '24%'}, ${tokens.border})`);
  root.style.setProperty('--theme-badge-subtle-text', isDark ? found.accent : g1);
}

function applyCardAndShadowTokens(found: ThemeDefinition, tokens: ThemeSurfaceTokens, isDark: boolean) {
  const root = document.documentElement;
  const crumbActive = isDark
    ? (contrastRatio(found.accent, tokens.surface) >= 4.5 ? found.accent : tokens.text)
    : (contrastRatio(found.color, tokens.surface) >= 4.5 ? found.color : tokens.text);
  root.style.setProperty('--theme-crumb-active', crumbActive);
  root.style.setProperty('--theme-crumb-parent', isDark ? '#cbd5e1' : '#334155');
  root.style.setProperty('--theme-crumb-separator', isDark ? '#cbd5e1' : '#475569');

  const { gaugeTrack, gaugeArcStart, gaugeArcEnd } = computeGaugeTokens(found, tokens, isDark);
  root.style.setProperty('--theme-gauge-track', gaugeTrack);
  root.style.setProperty('--theme-gauge-arc-start', gaugeArcStart);
  root.style.setProperty('--theme-gauge-arc-end', gaugeArcEnd);

  root.style.setProperty(
    '--shadow-3d',
    isDark
      ? '0 0 3px rgba(0, 0, 0, 0.34), -6px -6px 14px rgba(255, 255, 255, 0.05), 10px 12px 28px rgba(0, 0, 0, 0.54), inset 0 1px 0 rgba(255, 255, 255, 0.09)'
      : '0 0 3px rgba(31, 39, 51, 0.08), -6px -6px 14px rgba(255, 255, 255, 0.74), 10px 12px 28px rgba(31, 39, 51, 0.14), inset 0 1px 0 #ffffff'
  );
  root.style.setProperty(
    '--shadow-3d-hover',
    isDark
      ? '0 0 3px rgba(0, 0, 0, 0.38), -6px -6px 14px rgba(255, 255, 255, 0.06), 12px 16px 34px rgba(0, 0, 0, 0.64), inset 0 1px 0 rgba(255, 255, 255, 0.11)'
      : '0 0 3px rgba(31, 39, 51, 0.10), -6px -6px 14px rgba(255, 255, 255, 0.80), 12px 16px 34px rgba(31, 39, 51, 0.18), inset 0 1px 0 #ffffff'
  );
  root.style.setProperty(
    '--glass-edge',
    isDark ? 'inset 0 1px 0 rgba(255, 255, 255, 0.09)' : 'inset 0 1px 0 #ffffff'
  );
  root.style.setProperty(
    '--glass-highlight',
    isDark ? 'inset 0 1px 0 rgba(255, 255, 255, 0.09)' : 'inset 0 1px 0 #ffffff'
  );
  root.style.setProperty('--color-primary-glow', isDark ? `color-mix(in srgb, ${found.color} 26%, transparent)` : found.glow);

  const glass = computeGlassTokens(found, tokens, isDark);
  root.style.setProperty('--glass-overlay-bg', glass.overlayBg);
  root.style.setProperty('--glass-overlay-border', glass.overlayBorder);
  root.style.setProperty('--glass-dock-bg', glass.dockBg);
  root.style.setProperty('--glass-dock-border', glass.dockBorder);
  root.style.setProperty('--theme-surface-glass', glass.overlayBg);

  const semanticSeeds = { success: '#10b981', warning: '#f59e0b', danger: '#ef4444', info: '#0ea5e9' };
  for (const [name, seed] of Object.entries(semanticSeeds)) {
    const readable = contrastRatio(seed, tokens.surface) >= 3;
    root.style.setProperty(`--theme-${name}`, readable ? seed : (isDark ? found.accent : tokens.text));
  }
}

export function applyDomTheme(found: ThemeDefinition, currentMode: string) {
  if (typeof document === 'undefined') return;
  const isDark = currentMode === 'dark';
  const tokens = isDark ? found.dark : found.light;

  applyDomClasses(found, currentMode, isDark);
  applyBaseSurfaceTokens(found, tokens, isDark);
  applyGradientPalette(found, tokens, isDark);
  applyCardAndShadowTokens(found, tokens, isDark);

  try {
    localStorage.setItem('konoha-theme', found.id);
    localStorage.setItem('konoha-appearance-mode', currentMode);
  } catch (_) {
    // Non-fatal
  }
}
