/**
 * Local preview & inspection render dimension helpers mirroring src/mcp/three_asset/output_size.ts.
 */

export const ORIENTATIONS = ['portrait', 'landscape', 'square'] as const;

export const ASPECT_PRESETS: Record<string, [number, number]> = {
  '1:1': [1, 1],
  '4:3': [4, 3],
  '3:4': [3, 4],
  '16:9': [16, 9],
  '9:16': [9, 16]
};

export const LONG_EDGE_PRESETS = [512, 1024, 2048, 4096] as const;
export const MIN_EDGE = 64;
export const MAX_EDGE = 8192;
const DEFAULT_ORIENTATION = 'landscape';
const DEFAULT_ASPECT = '16:9';
const DEFAULT_LONG_EDGE = 1024;

export function ensureEven(value: unknown): number {
  const clamped = Math.max(MIN_EDGE, Math.min(MAX_EDGE, Math.round(Number(value) || MIN_EDGE)));
  return clamped % 2 === 0 ? clamped : clamped + 1 > MAX_EDGE ? clamped - 1 : clamped + 1;
}

export function orientationForAspect(aspectRatio: string): string {
  const match = /^\s*(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)\s*$/.exec(String(aspectRatio || ''));
  if (!match) return DEFAULT_ORIENTATION;
  const w = Number(match[1]);
  const h = Number(match[2]);
  if (!(w > 0) || !(h > 0)) return DEFAULT_ORIENTATION;
  if (Math.abs(w - h) < 1e-9) return 'square';
  return w > h ? 'landscape' : 'portrait';
}

function defaultAspectForOrientation(orientation: string): string {
  if (orientation === 'portrait') return '9:16';
  if (orientation === 'square') return '1:1';
  return DEFAULT_ASPECT;
}

function snapAspect(width: number, height: number): string {
  const ratio = width / height;
  let best: string | null = null;
  let bestDelta = Infinity;
  for (const [label, [w, h]] of Object.entries(ASPECT_PRESETS)) {
    const preset = w / h;
    const delta = Math.abs(ratio - preset) / preset;
    if (delta < bestDelta) {
      bestDelta = delta;
      best = label;
    }
  }
  if (best && bestDelta <= 0.02) return best;
  return `${width}:${height}`;
}

function resolvePresetSize(aspectRatio: string, longEdge: number): { width: number; height: number } {
  const pair = ASPECT_PRESETS[aspectRatio] || ASPECT_PRESETS[DEFAULT_ASPECT];
  const [aw, ah] = pair;
  const aspectRatioValue = aw / ah;
  const width = aspectRatioValue >= 1 ? longEdge : longEdge * aspectRatioValue;
  const height = aspectRatioValue >= 1 ? longEdge / aspectRatioValue : longEdge;
  return { width: ensureEven(width), height: ensureEven(height) };
}

export function localResolveOutputSize(options: Record<string, any> = {}) {
  const opts: Record<string, any> = options || {};
  const isFinitePos = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (isFinitePos(opts.width) && isFinitePos(opts.height) && opts.source === 'custom') {
    const width = ensureEven(opts.width);
    const height = ensureEven(opts.height);
    return {
      width,
      height,
      aspect_ratio: snapAspect(width, height),
      orientation: orientationForAspect(`${width}:${height}`),
      long_edge: Math.max(width, height),
      source: 'custom'
    };
  }

  const orientation = ORIENTATIONS.includes(opts.orientation) ? opts.orientation : DEFAULT_ORIENTATION;
  let aspectRatio = ASPECT_PRESETS[opts.aspect_ratio || opts.aspectRatio]
    ? opts.aspect_ratio || opts.aspectRatio
    : defaultAspectForOrientation(orientation);

  if (opts.orientation && orientationForAspect(aspectRatio) !== orientation) {
    aspectRatio = defaultAspectForOrientation(orientation);
  }

  const longEdgeRaw = Number(opts.long_edge || opts.longEdge);
  const longEdge =
    Number.isFinite(longEdgeRaw) && longEdgeRaw > 0
      ? Math.max(MIN_EDGE, Math.min(MAX_EDGE, Math.round(longEdgeRaw)))
      : DEFAULT_LONG_EDGE;

  const { width, height } = resolvePresetSize(aspectRatio, longEdge);
  return {
    width,
    height,
    aspect_ratio: aspectRatio,
    orientation: orientationForAspect(aspectRatio),
    long_edge: Math.max(width, height),
    source: 'preset'
  };
}
