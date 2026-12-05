/**
 * Keyframe contact-sheet planning.
 *
 * A full 38-second render is minutes of GPU time; a tiled sheet of keyframes is
 * seconds and is what a human actually reviews. The prototype did this with
 * `ffmpeg -vf "fps=1/N,scale=W:-1,tile=CxR"`; this module produces the frame
 * list and the tile geometry so the same sheet can be built by ffmpeg, by
 * Playwright screenshots, or by a critic reading the JSON.
 */

import type { ContactSheetFrame, ContactSheetPlan } from './schema.js';
import { MOTION_LIMITS } from './schema.js';
import { frameToTime, timeToFrame } from './cues.js';

export interface ContactSheetOptions {
  readonly intervalSeconds?: number;
  readonly columns?: number;
  readonly rows?: number;
  readonly tileWidth?: number;
  /** Sample times that must appear on the sheet whatever the interval says. */
  readonly keyTimes?: readonly number[];
}

/** Prototype defaults: one frame every 1.5 s, six across, five down, 480 px wide. */
export const CONTACT_SHEET_DEFAULTS = {
  intervalSeconds: 1.5,
  columns: 6,
  rows: 5,
  tileWidth: 480
} as const;

/**
 * Build the plan. Explicit key times win over the interval grid: a director
 * names the beats that matter (`hook`, `proof`, an impact frame), and those
 * appear even when the grid would skip them. Times are de-duplicated by frame
 * index so one frame is never sampled twice.
 */
export function planContactSheet(
  durationSeconds: number,
  fps: number = MOTION_LIMITS.defaultFps,
  options: ContactSheetOptions = {}
): ContactSheetPlan {
  const interval = options.intervalSeconds ?? CONTACT_SHEET_DEFAULTS.intervalSeconds;
  const columns = Math.max(1, options.columns ?? CONTACT_SHEET_DEFAULTS.columns);
  const rows = Math.max(1, options.rows ?? CONTACT_SHEET_DEFAULTS.rows);
  const tileWidth = Math.max(1, options.tileWidth ?? CONTACT_SHEET_DEFAULTS.tileWidth);

  if (interval <= 0) {
    throw new RangeError(`contact sheet interval must be positive, received ${interval}`);
  }

  const frames = new Map<number, ContactSheetFrame>();
  for (let time = 0; time <= durationSeconds + 1e-9; time += interval) {
    addFrame(frames, time, fps, 'grid');
  }
  for (const time of options.keyTimes ?? []) {
    if (time < 0 || time > durationSeconds) continue;
    addFrame(frames, time, fps, 'key');
  }
  addFrame(frames, durationSeconds, fps, 'end');

  return {
    columns,
    rows,
    intervalSeconds: interval,
    tileWidth,
    fps,
    frames: [...frames.values()].sort((a, b) => a.frame - b.frame)
  };
}

function addFrame(target: Map<number, ContactSheetFrame>, time: number, fps: number, kind: string): void {
  const frame = timeToFrame(time, fps);
  if (target.has(frame)) {
    const existing = target.get(frame) as ContactSheetFrame;
    if (kind === 'key' && !existing.label.includes('key')) {
      target.set(frame, { ...existing, label: `${existing.label} key` });
    }
    return;
  }
  const label = kind === 'key' ? `key_${frameToTime(frame, fps).toFixed(2)}s` : `t_${frameToTime(frame, fps).toFixed(2)}s`;
  target.set(frame, { label, time: frameToTime(frame, fps), frame });
}

/**
 * The sheets needed to cover the plan, because a 38 s scene at 1.5 s intervals
 * is 26 frames and one 6x5 tile holds 30. A plan that silently dropped the tail
 * would be a review that never saw the ending.
 */
export function sheetsRequired(plan: ContactSheetPlan): number {
  const capacity = plan.columns * plan.rows;
  return Math.max(1, Math.ceil(plan.frames.length / capacity));
}

/** Sheet index -> the frames it shows. */
export function sheetPages(plan: ContactSheetPlan): readonly (readonly ContactSheetFrame[])[] {
  const capacity = plan.columns * plan.rows;
  const pages: ContactSheetFrame[][] = [];
  for (let index = 0; index < plan.frames.length; index += capacity) {
    pages.push(plan.frames.slice(index, index + capacity));
  }
  return pages.length > 0 ? pages : [[]];
}

/**
 * The ffmpeg filter this plan corresponds to, for a sheet built by ffmpeg.
 *
 * `fps=1/interval` cannot express this plan: it samples the interval midpoints
 * (0.71 s, 2.21 s, …) rather than the planned frames, so explicit key times and the end
 * frame were silently missing from the sheet a critic reviews. `select` on the plan's own
 * frame indices samples exactly what `planContactSheet()` planned.
 */
export function toFfmpegFilter(plan: ContactSheetPlan): string {
  if (plan.frames.length === 0) {
    throw new RangeError('contact sheet plan holds no frames, so there is nothing to select');
  }
  // Commas inside a filter argument are escaped, and the whole expression is quoted so a
  // shell passes it through untouched.
  const select = plan.frames.map((frame) => `eq(n\\,${frame.frame})`).join('+');
  return `select='${select}',scale=${plan.tileWidth}:-1,tile=${plan.columns}x${plan.rows}`;
}

/**
 * The output filename pattern that pairs with {@link toFfmpegFilter}.
 *
 * ffmpeg's `tile` filter writes one file per gridful of frames, but only when the output
 * name carries a numbered pattern. A plan needing more than one sheet therefore needs
 * `sheet-%02d.png`; without it ffmpeg writes the first page and the tail of the scene is
 * never reviewed.
 */
export function toFfmpegOutputPattern(plan: ContactSheetPlan, baseName = 'sheet', extension = 'png'): string {
  const suffix = sheetsRequired(plan) > 1 ? '-%02d' : '';
  return `${baseName}${suffix}.${extension}`;
}
