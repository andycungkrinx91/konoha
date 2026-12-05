/**
 * Deterministic camera evaluation and the continuous-glide rule.
 *
 * The prototype drove the camera from a pure `pose(t)` function
 * (`motion_v2/src/scene01_three.mjs`) with hand-written waypoints per beat. This
 * module keeps the purity and adds the rule that made the result feel alive:
 * the camera never holds still for a whole beat. A static hold of four frames or
 * more reads as a frozen frame, so `validateGlide` rejects it.
 */

import { MOTION_LIMITS } from './schema.js';
import type { CameraPose, CameraSegment, CameraTrack, Vec3 } from './schema.js';

/** Hermite smoothstep: zero velocity at both ends, so segments join without a snap. */
export function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge1 === edge0) return value < edge0 ? 0 : 1;
  const x = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return x * x * (3 - 2 * x);
}

export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

function lerpVec(from: Vec3, to: Vec3, t: number): Vec3 {
  return [lerp(from[0], to[0], t), lerp(from[1], to[1], t), lerp(from[2], to[2], t)];
}

function blend(from: CameraPose, to: CameraPose, t: number): CameraPose {
  const fov = lerp(from.fov ?? MOTION_LIMITS.defaultFov, to.fov ?? MOTION_LIMITS.defaultFov, t);
  const roll = lerp(from.roll ?? MOTION_LIMITS.defaultRoll, to.roll ?? MOTION_LIMITS.defaultRoll, t);
  return {
    position: lerpVec(from.position, to.position, t),
    target: lerpVec(from.target, to.target, t),
    fov,
    roll
  };
}

/** Distance between two poses: position, look-at target, fov and roll. */
export function poseDistance(a: CameraPose, b: CameraPose): number {
  const dp = Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1], a.position[2] - b.position[2]);
  const dt = Math.hypot(a.target[0] - b.target[0], a.target[1] - b.target[1], a.target[2] - b.target[2]);
  const df = Math.abs((a.fov ?? MOTION_LIMITS.defaultFov) - (b.fov ?? MOTION_LIMITS.defaultFov));
  const dr = Math.abs((a.roll ?? MOTION_LIMITS.defaultRoll) - (b.roll ?? MOTION_LIMITS.defaultRoll));
  return dp + dt + df + dr;
}

/**
 * The pose at time `t`, exactly as the prototype computed it: find the segment,
 * ease inside it, interpolate. Outside the track the nearest endpoint is
 * returned rather than extrapolating, so a frame index past the end is still a
 * defined pose instead of `NaN`.
 */
export function poseAt(track: CameraTrack, t: number): CameraPose {
  if (track.segments.length === 0) {
    return { position: [0, 0, 0], target: [0, 0, 0] };
  }
  const clamped = Math.min(Math.max(t, 0), track.durationSeconds);
  const segment = findSegment(track.segments, clamped);
  const span = segment.end - segment.start;
  const eased = span <= 0 ? 1 : smoothstep(0, 1, (clamped - segment.start) / span);
  const base = blend(segment.from, segment.to, eased);
  return applyImpacts(track, base, clamped);
}

function findSegment(segments: readonly CameraSegment[], t: number): CameraSegment {
  for (const segment of segments) {
    if (t >= segment.start && t <= segment.end) return segment;
  }
  const first = segments[0] as CameraSegment;
  const last = segments[segments.length - 1] as CameraSegment;
  return t < first.start ? first : last;
}

/**
 * Impact shakes decay to nothing, and they are a deterministic function of `t`:
 * no `Math.random`, no clock. A flip-shake is a damped sine on the look-at
 * target only, because moving the position as well reads as a camera fault
 * rather than as an impact. `position`, `fov` and `roll` are passed through
 * untouched, which is what this function's contract has always said.
 */
function applyImpacts(track: CameraTrack, pose: CameraPose, t: number): CameraPose {
  const impacts = track.impacts ?? [];
  let target = pose.target;
  for (const impact of impacts) {
    const age = t - impact.at;
    if (age < 0 || age > impact.decaySeconds) continue;
    const decay = 1 - age / impact.decaySeconds;
    const wave = Math.sin((age / impact.decaySeconds) * Math.PI * 3) * impact.amplitude * decay * decay;
    target = [target[0], target[1] + wave * 0.5, target[2]];
  }
  return { ...pose, target };
}

export interface GlideViolation {
  readonly startFrame: number;
  readonly endFrame: number;
  readonly lengthFrames: number;
  readonly time: number;
}

export interface GlideReport {
  readonly ok: boolean;
  readonly frames: number;
  readonly minFrameDelta: number;
  readonly violations: readonly GlideViolation[];
}

/**
 * The rule: no run of `maxStaticHoldFrames` or more consecutive frames where the
 * pose does not move by at least `epsilon`. Two frames of stillness at a beat
 * boundary is deliberate punctuation; four is a dead frame.
 */
export function validateGlide(track: CameraTrack, epsilon = 1e-6): GlideReport {
  const totalFrames = Math.floor(track.durationSeconds * track.fps);
  const deltas: number[] = [];
  let previous = poseAt(track, 0);
  for (let frame = 1; frame <= totalFrames; frame += 1) {
    const current = poseAt(track, frame / track.fps);
    deltas.push(poseDistance(previous, current));
    previous = current;
  }

  const violations: GlideViolation[] = [];
  let runStart = -1;
  for (let index = 0; index <= deltas.length; index += 1) {
    const still = index < deltas.length && (deltas[index] as number) < epsilon;
    if (still && runStart === -1) runStart = index;
    if (!still && runStart !== -1) {
      const lengthFrames = index - runStart;
      if (lengthFrames >= MOTION_LIMITS.maxStaticHoldFrames) {
        violations.push({
          startFrame: runStart + 1,
          endFrame: index,
          lengthFrames,
          time: (runStart + 1) / track.fps
        });
      }
      runStart = -1;
    }
  }

  return {
    ok: violations.length === 0,
    frames: totalFrames,
    minFrameDelta: deltas.length === 0 ? 0 : Math.min(...deltas),
    violations
  };
}

/**
 * Build a track from the prototype's waypoint shape: `[[t, position, target], ...]`.
 * Each consecutive pair becomes one segment, so the waypoint list a director
 * writes is the whole choreography.
 */
function poseFromWaypoint(waypoint: readonly [number, Vec3, Vec3, number?, number?]): CameraPose {
  return {
    position: waypoint[1],
    target: waypoint[2],
    ...(waypoint[3] === undefined ? {} : { fov: waypoint[3] }),
    ...(waypoint[4] === undefined ? {} : { roll: waypoint[4] })
  };
}

/**
 * Build a track from the prototype's waypoint shape: `[[t, position, target], ...]`.
 * Each consecutive pair becomes one segment, so the waypoint list a director
 * writes is the whole choreography. A waypoint may carry `fov` and `roll` as its
 * fourth and fifth elements; omitted values interpolate from the defaults.
 */
export function trackFromWaypoints(
  waypoints: readonly (readonly [number, Vec3, Vec3, number?, number?])[],
  options: { fps?: number; impacts?: CameraTrack['impacts'] } = {}
): CameraTrack {
  const segments: CameraSegment[] = [];
  for (let index = 1; index < waypoints.length; index += 1) {
    const previous = waypoints[index - 1] as readonly [number, Vec3, Vec3, number?, number?];
    const current = waypoints[index] as readonly [number, Vec3, Vec3, number?, number?];
    segments.push({
      start: previous[0],
      end: current[0],
      from: poseFromWaypoint(previous),
      to: poseFromWaypoint(current)
    });
  }
  const last = waypoints[waypoints.length - 1];
  return {
    fps: options.fps ?? MOTION_LIMITS.defaultFps,
    durationSeconds: last ? last[0] : 0,
    segments,
    ...(options.impacts ? { impacts: options.impacts } : {})
  };
}
