/**
 * @konoha/motion — deterministic motion timeline primitives.
 *
 * Extracted from the `konoha-anime-film/motion_v2` prototype: the parts that are
 * pure functions of time, and therefore testable, portable and safe to hand to
 * the Yamanaka 3D subsystem. Nothing here renders, launches a browser, or reads a
 * clock.
 *
 * Layer: primitives (ADR-0001) — this package depends on nothing.
 */

export { MOTION_LIMITS } from './schema.js';
export type {
  CameraPose,
  CameraSegment,
  CameraTrack,
  ContactSheetFrame,
  ContactSheetPlan,
  Impact,
  ResolvedCue,
  SpokenCue,
  Vec3,
  VisemeFrame
} from './schema.js';

export { frameToTime, resolveCue, resolveCues, timeToFrame, validateCues, visemeFrameIndex } from './cues.js';
export type { CueValidation } from './cues.js';

export { lerp, poseAt, poseDistance, smoothstep, trackFromWaypoints, validateGlide } from './camera.js';
export type { GlideReport, GlideViolation } from './camera.js';

export { CONTACT_SHEET_DEFAULTS, planContactSheet, sheetPages, sheetsRequired, toFfmpegFilter, toFfmpegOutputPattern } from './contact-sheet.js';
export type { ContactSheetOptions } from './contact-sheet.js';
