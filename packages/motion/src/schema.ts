/**
 * Types for the deterministic motion timeline.
 *
 * These mirror the contracts the `motion_v2` prototype proved out
 * (`SCENE_SCHEMA.json` v2, `BEAT_MAP_ALL.json` cues, `visemes_sceneNN.json`
 * frames) and stay runtime-free: types and constants only.
 */

/** A 3-component vector, in the scene's world units. */
export type Vec3 = readonly [x: number, y: number, z: number];

/** A resolved camera pose at one instant. */
export interface CameraPose {
  readonly position: Vec3;
  readonly target: Vec3;
  /** Vertical field of view in degrees. Defaults to 50 when omitted. */
  readonly fov?: number;
  /** Camera roll in degrees around the view axis. Defaults to 0 when omitted. */
  readonly roll?: number;
}

/** One linear camera segment, interpolated with a smoothstep ease. */
export interface CameraSegment {
  readonly start: number;
  readonly end: number;
  readonly from: CameraPose;
  readonly to: CameraPose;
}

/** A whole scene's camera choreography. Segments must be contiguous. */
export interface CameraTrack {
  readonly fps: number;
  readonly durationSeconds: number;
  readonly segments: readonly CameraSegment[];
  /**
   * Decaying impact shakes, in seconds from scene start. Each one offsets the
   * pose by `amplitude` world units and decays over `decaySeconds`.
   */
  readonly impacts?: readonly Impact[];
}

export interface Impact {
  readonly at: number;
  readonly amplitude: number;
  readonly decaySeconds: number;
}

/** One spoken line, from the prototype's beat map. */
export interface SpokenCue {
  readonly id: string;
  readonly speaker: string;
  readonly start: number;
  readonly end: number;
}

/** A cue resolved into the frame its visual trigger must fire on. */
export interface ResolvedCue extends SpokenCue {
  readonly leadFrames: number;
  readonly triggerTime: number;
  readonly triggerFrame: number;
}

/** A per-frame lip-sync / audio envelope sample. */
export interface VisemeFrame {
  readonly frame: number;
  readonly t: number;
  readonly speaker: string | null;
  readonly viseme: number;
  readonly rms: number;
}

/** Keyframe sampling plan for a side-by-side review sheet. */
export interface ContactSheetPlan {
  readonly columns: number;
  readonly rows: number;
  readonly intervalSeconds: number;
  readonly tileWidth: number;
  /** Frame rate the plan's frame indices were computed at. */
  readonly fps: number;
  readonly frames: readonly ContactSheetFrame[];
}

export interface ContactSheetFrame {
  readonly label: string;
  readonly time: number;
  readonly frame: number;
}

/** Bounds the rule set allows. Exported so callers and tests share one source. */
export const MOTION_LIMITS = {
  /** A hold longer than this many frames is a dead frame and must be rejected. */
  maxStaticHoldFrames: 4,
  /** Visual triggers may anticipate the spoken line by at most this many frames. */
  maxCueLeadFrames: 3,
  /** The prototype's frame rate; every scene in the beat map uses it. */
  defaultFps: 24,
  /** Vertical field of view in degrees applied when a pose omits `fov`. */
  defaultFov: 50,
  /** Roll in degrees applied when a pose omits `roll`. */
  defaultRoll: 0
} as const;
