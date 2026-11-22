/**
 * src/mcp/three_asset/output_size.js
 *
 * Output size (preview / inspection render / reference image) — deliberately
 * separate from the square power-of-two Texture Resolution control.
 */

export const ORIENTATIONS = Object.freeze(['portrait', 'landscape', 'square']);
export const ASPECT_PRESETS = Object.freeze({
  '1:1': Object.freeze([1, 1] as const),
  '4:3': Object.freeze([4, 3] as const),
  '3:4': Object.freeze([3, 4] as const),
  '16:9': Object.freeze([16, 9] as const),
  '9:16': Object.freeze([9, 16] as const)
} as const);
export const LONG_EDGE_PRESETS = Object.freeze([512, 1024, 2048, 4096]);
export const MIN_EDGE = 64;
export const MAX_EDGE = 8192;
export const DEFAULT_ORIENTATION = 'landscape';
export const DEFAULT_ASPECT = '16:9';
export const DEFAULT_LONG_EDGE = 1024;
export const WARN_LONG_EDGE = 4096;

function isFinitePositive(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function evenFloor(value: number): number {
  const rounded = Math.floor(value / 2) * 2;
  return rounded >= MIN_EDGE ? rounded : MIN_EDGE;
}

function ensureEven(value: number): number {
  const clamped = Math.max(MIN_EDGE, Math.min(MAX_EDGE, Math.round(value)));
  return clamped % 2 === 0 ? clamped : clamped + 1 > MAX_EDGE ? clamped - 1 : clamped + 1;
}

function orientationForAspect(aspectRatio: unknown): string {
  const match = /^\s*(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)\s*$/.exec(String(aspectRatio || ''));
  if (!match) return DEFAULT_ORIENTATION;
  const w = Number(match[1]);
  const h = Number(match[2]);
  if (!(w > 0) || !(h > 0)) return DEFAULT_ORIENTATION;
  if (Math.abs(w - h) < 1e-9) return 'square';
  return w > h ? 'landscape' : 'portrait';
}

function defaultAspectForOrientation(orientation: unknown): string {
  if (orientation === 'portrait') return '9:16';
  if (orientation === 'square') return '1:1';
  return DEFAULT_ASPECT;
}

function snapAspect(width: number, height: number): string {
  const ratio = width / height;
  let best = null;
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

function resolvePresetSize(aspectRatio: unknown, longEdge: unknown): Record<string, unknown> {
  const key = String(aspectRatio == null ? '' : aspectRatio);
  const presets = ASPECT_PRESETS as Record<string, readonly [number, number]>;
  const pair = presets[key] || presets[DEFAULT_ASPECT];
  const [aw, ah] = pair;
  // Long edge travels to whichever axis is longer in the preset.
  const aspectRatioValue = aw / ah;
  const edge = Number(longEdge);
  let width: number;
  let height: number;
  if (aspectRatioValue >= 1) {
    width = edge;
    height = edge / aspectRatioValue;
  } else {
    height = edge;
    width = edge * aspectRatioValue;
  }
  return { width: ensureEven(width), height: ensureEven(height) };
}

/**
 * Resolve a user-facing output size selection into concrete pixel dimensions.
 * Custom W×H wins when both are finite; otherwise the orientation/aspect/long-edge
 * preset path is used. Never throws.
 */
function resolveOutputSize(options: Record<string, unknown> = {}): Record<string, unknown> {
  const opts = options || {};
  if (isFinitePositive(opts.width) && isFinitePositive(opts.height)) {
    const width = ensureEven(Number(opts.width));
    const height = ensureEven(Number(opts.height));
    return {
      width,
      height,
      aspect_ratio: snapAspect(width, height),
      orientation: orientationForAspect(`${width}:${height}`),
      long_edge: Math.max(width, height),
      source: 'custom'
    };
  }

  const requestedOrientation = String(opts.orientation == null ? '' : opts.orientation);
  const orientation = ORIENTATIONS.includes(requestedOrientation) ? requestedOrientation : DEFAULT_ORIENTATION;
  const requestedAspect = String(opts.aspectRatio == null ? '' : opts.aspectRatio);
  let aspectRatio = (ASPECT_PRESETS as Record<string, unknown>)[requestedAspect]
    ? requestedAspect
    : defaultAspectForOrientation(orientation);
  // Keep orientation and aspect coherent when only one of them was supplied.
  const aspectOrientation = orientationForAspect(aspectRatio);
  if (opts.orientation && opts.aspectRatio && aspectOrientation !== orientation) {
    aspectRatio = defaultAspectForOrientation(orientation);
  }
  const longEdge = isFinitePositive(opts.longEdge)
    ? Math.max(MIN_EDGE, Math.min(MAX_EDGE, Math.round(Number(opts.longEdge))))
    : DEFAULT_LONG_EDGE;

  const preset = resolvePresetSize(aspectRatio, longEdge) as { width: number; height: number };
  const { width, height } = preset;
  return {
    width,
    height,
    aspect_ratio: aspectRatio,
    orientation: orientationForAspect(aspectRatio),
    long_edge: Math.max(width, height),
    source: 'preset'
  };
}

/**
 * Clamp an output size against available VRAM when the effective compute mode is GPU.
 * 4 bytes/px, 4 concurrent buffers, 4x headroom. Passthrough for CPU / unknown VRAM.
 */
function clampOutputSizeForVram(size: Record<string, unknown>, options: Record<string, unknown> = {}): Record<string, unknown> {
  const opts = options || {};
  const base = resolveOutputSize(size || {}) as { width: number; height: number } & Record<string, unknown>;
  const vram = Number(opts.vramTotalBytes);
  if (opts.effectiveComputeMode !== 'gpu' || !(vram > 0)) return { ...base, clamped: false };

  // 4 bytes/px × 4 buffers (beauty + depth + normal + temp) × 4x headroom = 64 bytes/px.
  const maxPixels = vram / 64;
  const cap = Math.max(MIN_EDGE, Math.floor(Math.sqrt(maxPixels)));
  const maxEdge = Math.max(base.width, base.height);
  if (maxEdge <= cap) return { ...base, clamped: false, vram_cap_edge: cap };

  const scale = cap / maxEdge;
  const width = evenFloor(base.width * scale);
  const height = evenFloor(base.height * scale);
  return {
    ...base,
    width,
    height,
    long_edge: Math.max(width, height),
    clamped: true,
    requested_max_edge: maxEdge,
    vram_cap_edge: cap
  };
}

/**
 * Human-readable warning string for an output size, or null when nothing needs flagging.
 */
function withWarningSuffix(size: Record<string, unknown> | null | undefined): string | null {
  const s = (size || {}) as Record<string, unknown>;
  if (s.clamped) {
    return `Output Size ${s.requested_max_edge}px exceeded the VRAM budget and was clamped to ${Math.max(Number(s.width), Number(s.height))}px.`;
  }
  if (Math.max(Number(s.width) || 0, Number(s.height) || 0) >= WARN_LONG_EDGE) {
    return `Output Size ${Math.max(Number(s.width), Number(s.height))}px is very large and may exhaust VRAM under Force GPU.`;
  }
  return null;
}

export {
  orientationForAspect,
  resolveOutputSize,
  clampOutputSizeForVram,
  withWarningSuffix
};
