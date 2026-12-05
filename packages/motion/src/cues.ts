/**
 * Word-timed cue resolution.
 *
 * The prototype timed every visual trigger against the spoken line it belongs to
 * (`BEAT_MAP_ALL.json` cues with `start`/`end`), never against a wall clock, and
 * let the trigger land a few frames early so the eye is already moving when the
 * syllable arrives. This module turns a cue list into exact frame indices.
 */

import { MOTION_LIMITS } from './schema.js';
import type { ResolvedCue, SpokenCue } from './schema.js';

/** Seconds -> frame index, floored so a trigger never fires after its line. */
export function timeToFrame(seconds: number, fps: number): number {
  return Math.max(0, Math.floor(seconds * fps + 1e-9));
}

export function frameToTime(frame: number, fps: number): number {
  return frame / fps;
}

/**
 * Resolve one cue. `leadFrames` is how early the visual lands: 0 for a hard
 * sync (a slam on the beat), up to 3 for a wind-up. Anything outside 0..3 is
 * clamped rather than rejected, because the caller is usually a language model
 * filling a slot and a clamp is the safer failure.
 */
export function resolveCue(cue: SpokenCue, fps: number, leadFrames = 0): ResolvedCue {
  const lead = Math.min(MOTION_LIMITS.maxCueLeadFrames, Math.max(0, Math.round(leadFrames)));
  const triggerFrame = Math.max(0, timeToFrame(cue.start, fps) - lead);
  return {
    ...cue,
    leadFrames: lead,
    triggerTime: frameToTime(triggerFrame, fps),
    triggerFrame
  };
}

export function resolveCues(cues: readonly SpokenCue[], fps: number, leadFrames = 0): readonly ResolvedCue[] {
  return cues.map((cue) => resolveCue(cue, fps, leadFrames));
}

export interface CueValidation {
  readonly ok: boolean;
  readonly problems: readonly string[];
}

/**
 * Cue-list invariants the prototype relied on implicitly: a line must end after
 * it starts, no two lines may overlap, and every line must sit inside the scene.
 * Overlapping lines are the one failure that cannot be repaired downstream, since
 * two viseme streams would both claim the mouth.
 */
export function validateCues(cues: readonly SpokenCue[], durationSeconds: number): CueValidation {
  const problems: string[] = [];
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  for (let index = 0; index < sorted.length; index += 1) {
    const cue = sorted[index] as SpokenCue;
    if (cue.end <= cue.start) {
      problems.push(`${cue.id}: end ${cue.end}s is not after start ${cue.start}s`);
    }
    if (cue.start < 0) {
      problems.push(`${cue.id}: start ${cue.start}s is before the scene`);
    }
    if (cue.end > durationSeconds) {
      problems.push(`${cue.id}: end ${cue.end}s is past the ${durationSeconds}s scene`);
    }
    const next = sorted[index + 1];
    if (next && next.start < cue.end) {
      problems.push(`${cue.id} overlaps ${next.id} (${cue.end}s > ${next.start}s)`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/**
 * The frame whose viseme applies at time `t`. The prototype indexed the viseme
 * table with `Math.round(t * fps)` clamped to the table length; keeping the same
 * arithmetic here is what makes the ported lip-sync match the rendered film.
 */
export function visemeFrameIndex(t: number, fps: number, frameCount: number): number {
  if (frameCount <= 0) return 0;
  return Math.min(frameCount - 1, Math.max(0, Math.round(t * fps)));
}
