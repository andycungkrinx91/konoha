/**
 * Four user-facing generation quality levels.
 *
 * A user only has to learn `low`, `normal`, `high`, `ultra`; each level expands into the
 * one knob the procedural builder genuinely reads — the target polycount, which drives
 * segment density. Geometry is the real quality lever in this pipeline, so a level never
 * advertises a texture or material switch the builder would ignore.
 *
 * Legacy identifiers (`draft`, `standard`) stay resolvable so jobs recorded before the
 * rename and older API clients keep landing on the same level.
 */

export interface QualityLevel {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly targetPolycount: number;
}

export interface ResolvedQualityLevel {
  id: string;
  level: QualityLevel;
  requested: string | null;
  aliased: boolean;
  known: boolean;
}

export const QUALITY_LEVELS: Readonly<Record<string, QualityLevel>> = Object.freeze({
  low: Object.freeze({
    id: 'low',
    label: 'Low',
    summary: 'Fast silhouette preview for layout and scale checks',
    targetPolycount: 3000
  }),
  normal: Object.freeze({
    id: 'normal',
    label: 'Normal',
    summary: 'Everyday game asset with smooth curved surfaces',
    targetPolycount: 12000
  }),
  high: Object.freeze({
    id: 'high',
    label: 'High',
    summary: 'Hero asset with dense bevelled edges for close-up shots',
    targetPolycount: 35000
  }),
  ultra: Object.freeze({
    id: 'ultra',
    label: 'Ultra',
    summary: 'Maximum tessellation for film-grade close-ups',
    targetPolycount: 85000
  })
});

export const LEVEL_ORDER: readonly string[] = Object.freeze(['low', 'normal', 'high', 'ultra']);

export const LEGACY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  draft: 'low',
  standard: 'normal',
  medium: 'normal',
  max: 'ultra',
  maximum: 'ultra'
});

export const POLYCOUNT_FLOOR = 500;
export const POLYCOUNT_CEILING = 200000;

export function normalizeLevelId(name: unknown): string | null {
  if (name === null || name === undefined || name === '') return null;
  const key = String(name).trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (QUALITY_LEVELS[key]) return key;
  if (LEGACY_ALIASES[key]) return LEGACY_ALIASES[key];
  return null;
}

export function resolveQualityLevel(name: unknown, fallbackId: string = 'normal'): ResolvedQualityLevel {
  const requested =
    name === null || name === undefined || name === ''
      ? null
      : String(name).trim().toLowerCase();
  const matched = normalizeLevelId(requested);
  const id = matched || normalizeLevelId(fallbackId) || 'normal';
  return {
    id,
    level: QUALITY_LEVELS[id],
    requested,
    aliased: Boolean(requested) && requested !== id,
    known: matched !== null
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export interface LevelOptions {
  quality_preset: string;
  target_polycount: number;
}

export function expandLevelOptions(
  levelId: unknown,
  overrides: { target_polycount?: unknown } = {}
): LevelOptions {
  const { level } = resolveQualityLevel(levelId);
  return {
    quality_preset: level.id,
    target_polycount: clampInt(
      overrides.target_polycount,
      POLYCOUNT_FLOOR,
      POLYCOUNT_CEILING,
      level.targetPolycount
    )
  };
}

export function listQualityLevels(): QualityLevel[] {
  return LEVEL_ORDER.map((id) => ({ ...QUALITY_LEVELS[id] }));
}
