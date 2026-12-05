/**
 * Shared design tokens and deterministic theme/cover selection across PDF, DOCX, PPTX, and SVG document engines.
 */
import * as crypto from 'node:crypto';

export interface GradientTheme {
  name: string;
  colors: [string, string, string, string];
  bg: string;
}

export interface SelectedGradientTheme extends GradientTheme {
  key: string;
}

export interface DocumentFontTokens {
  body: string;
  display: string;
  mono: string;
  cssBody: string;
  cssDisplay: string;
  cssMono: string;
}

export interface DocumentMarginsMm {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface DocumentMarginsTwips {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface DocumentHeadingScale {
  titlePt: number;
  h1Pt: number;
  h2Pt: number;
  h3Pt: number;
  bodyPt: number;
  captionPt: number;
  lineHeight: number;
}

export interface DocumentDesignTokens {
  title: string;
  classification: string;
  theme: SelectedGradientTheme;
  coverModel: string;
  fonts: DocumentFontTokens;
  marginsMm: DocumentMarginsMm;
  marginsTwips: DocumentMarginsTwips;
  headingScale: DocumentHeadingScale;
  footerText: string;
}

export interface ResolveDocumentDesignTokensOptions {
  title?: string;
  theme?: string;
  classification?: string;
  coverModel?: string;
  cover_model?: string;
}

export const DOCUMENT_DEFAULT_TITLE = 'Technical Architecture Specification';
export const DOCUMENT_DEFAULT_CLASSIFICATION = 'Production Standard (v1.0.0)';

export const GRADIENT_THEMES: Record<string, GradientTheme> = {
  theme_01: {
    name: 'Electric Azure & Amber',
    colors: ['#3B82F6', '#14B8A6', '#8B5CF6', '#F97316'],
    bg: '#FAFBFD'
  },
  theme_02: {
    name: 'Sunfire Rose & Lime',
    colors: ['#EAB308', '#EC4899', '#84CC16', '#06B6D4'],
    bg: '#FAFBFD'
  },
  theme_03: {
    name: 'Indigo Flamingo & Gold',
    colors: ['#6366F1', '#F43F5E', '#3B82F6', '#EAB308'],
    bg: '#FAFBFD'
  },
  theme_04: {
    name: 'Cyber Violet & Coral',
    colors: ['#8B5CF6', '#06B6D4', '#F97316', '#EC4899'],
    bg: '#FAFBFD'
  },
  theme_05: {
    name: 'Teal Lime & Crimson',
    colors: ['#14B8A6', '#84CC16', '#6366F1', '#F43F5E'],
    bg: '#FAFBFD'
  },
  theme_06: {
    name: 'Tangerine Sun & Neon Pink',
    colors: ['#F97316', '#EAB308', '#3B82F6', '#EC4899'],
    bg: '#FAFBFD'
  },
  theme_07: {
    name: 'Cyan Amethyst & Indigo',
    colors: ['#06B6D4', '#8B5CF6', '#14B8A6', '#6366F1'],
    bg: '#FAFBFD'
  },
  theme_08: {
    name: 'Berry Rose & Citrus Lime',
    colors: ['#EC4899', '#F43F5E', '#EAB308', '#84CC16'],
    bg: '#FAFBFD'
  },
  theme_09: {
    name: 'Blue Velvet & Sunset Ruby',
    colors: ['#3B82F6', '#6366F1', '#06B6D4', '#F43F5E'],
    bg: '#FAFBFD'
  },
  theme_10: {
    name: 'Spring Emerald & Iris Gold',
    colors: ['#84CC16', '#14B8A6', '#EAB308', '#8B5CF6'],
    bg: '#FAFBFD'
  }
};

export const THEME_ALIASES: Record<string, string> = {
  amber_coral: 'theme_06',
  cyber_indigo: 'theme_03',
  ocean_teal: 'theme_01',
  nordic_crimson: 'theme_08'
};

export const COVER_MODELS: string[] = [
  'geometric_polyhedra',
  'contour_wave_ribbons',
  'isometric_tech_monoliths',
  'orbital_quantum_rings'
];

export const DOCUMENT_FONTS: Readonly<DocumentFontTokens> = Object.freeze({
  body: 'Inter',
  display: 'Inter',
  mono: 'JetBrains Mono',
  cssBody: "'Inter', -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif",
  cssDisplay: "'Inter', -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, sans-serif",
  cssMono: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace"
});

// 20 mm converted to OOXML twips: round((20 / 25.4) * 1440) = 1134
export const DOCUMENT_MARGINS_MM: Readonly<DocumentMarginsMm> = Object.freeze({
  top: 20,
  right: 20,
  bottom: 20,
  left: 20
});

export const DOCUMENT_MARGINS_TWIPS: Readonly<DocumentMarginsTwips> = Object.freeze({
  top: 1134,
  right: 1134,
  bottom: 1134,
  left: 1134
});

export const DOCUMENT_HEADING_SCALE: Readonly<DocumentHeadingScale> = Object.freeze({
  titlePt: 26,
  h1Pt: 20,
  h2Pt: 16,
  h3Pt: 13,
  bodyPt: 10,
  captionPt: 8.5,
  lineHeight: 1.5
});

/**
 * Deterministically maps a domain salt and seed string to `[0, length)`.
 */
export function hashDeterministicIndex(salt: string, seed: string | undefined, length: number): number {
  if (length <= 0) {
    return 0;
  }
  const normalizedSeed = seed && seed.trim().length > 0 ? seed.trim() : DOCUMENT_DEFAULT_TITLE;
  const digest = crypto.createHash('sha256').update(`${salt}:${normalizedSeed}`, 'utf8').digest();
  return digest.readUInt32BE(0) % length;
}

/**
 * Resolves a cover visual model, hashing deterministically from `title` when unspecified or unrecognized.
 */
export function selectCoverModel(model?: string, title?: string): string {
  if (model && COVER_MODELS.includes(model)) {
    return model;
  }
  const index = hashDeterministicIndex('cover', title, COVER_MODELS.length);
  return COVER_MODELS[index];
}

/**
 * Resolves a 4-color gradient theme, hashing deterministically from `title` when unspecified or unrecognized.
 */
export function selectGradientTheme(themeKey?: string, title?: string): SelectedGradientTheme {
  let resolvedKey = themeKey;
  if (resolvedKey && THEME_ALIASES[resolvedKey]) {
    resolvedKey = THEME_ALIASES[resolvedKey];
  }
  if (resolvedKey && GRADIENT_THEMES[resolvedKey]) {
    return { key: resolvedKey, ...GRADIENT_THEMES[resolvedKey] };
  }
  const keys = Object.keys(GRADIENT_THEMES);
  const index = hashDeterministicIndex('theme', title, keys.length);
  const selectedKey = keys[index];
  return { key: selectedKey, ...GRADIENT_THEMES[selectedKey] };
}

/**
 * Normalizes caller classification label with shared fallback across document engines.
 */
export function resolveClassificationLabel(classification?: string): string {
  if (typeof classification === 'string' && classification.trim().length > 0) {
    return classification.trim();
  }
  return DOCUMENT_DEFAULT_CLASSIFICATION;
}

/**
 * Formats a consistent running footer string honoring caller classification.
 */
export function formatFooterText(
  classification?: string,
  pageInfo?: { current: number; total: number; unit?: 'Page' | 'Slide' }
): string {
  const label = resolveClassificationLabel(classification);
  if (!pageInfo) {
    return label;
  }
  const unit = pageInfo.unit || 'Page';
  return `${label}   |   ${unit} ${pageInfo.current} of ${pageInfo.total}`;
}

/**
 * Resolves the complete cross-engine document design token bundle for PDF, DOCX, and PPTX generators.
 */
export function resolveDocumentDesignTokens(
  options: ResolveDocumentDesignTokensOptions = {}
): DocumentDesignTokens {
  const title = typeof options.title === 'string' && options.title.trim().length > 0
    ? options.title.trim()
    : DOCUMENT_DEFAULT_TITLE;
  const classification = resolveClassificationLabel(options.classification);
  const theme = selectGradientTheme(options.theme, title);
  const coverModel = selectCoverModel(options.coverModel || options.cover_model, title);

  return {
    title,
    classification,
    theme,
    coverModel,
    fonts: { ...DOCUMENT_FONTS },
    marginsMm: { ...DOCUMENT_MARGINS_MM },
    marginsTwips: { ...DOCUMENT_MARGINS_TWIPS },
    headingScale: { ...DOCUMENT_HEADING_SCALE },
    footerText: classification
  };
}
