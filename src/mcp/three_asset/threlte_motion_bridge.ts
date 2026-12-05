/**
 * Motion choreography, contact-sheet planning, and camera-glide bridge built over `@konoha/motion`
 * for `threlte_video_renderer` and Yamanaka story pipelines.
 */

import type {
  CameraPose,
  CameraTrack,
  ContactSheetOptions,
  ContactSheetPlan,
  CueValidation,
  GlideReport,
  ResolvedCue,
  SpokenCue,
  Vec3,
} from '@konoha/motion' with { 'resolution-mode': 'import' };

export interface EpisodeCueLike {
  id?: string;
  speaker?: string;
  start?: number;
  end?: number;
  frame?: number;
  startFrame?: number;
  at?: number;
  time?: number;
}

export interface EpisodeCameraKeyframeLike {
  frame?: number;
  position?: Vec3;
  target?: Vec3;
  dutchDeg?: number;
  fov?: number;
}

export interface EpisodeCameraRailLike {
  keyframes?: ReadonlyArray<EpisodeCameraKeyframeLike>;
  impacts?: CameraTrack['impacts'];
  easing?: string;
  trauma?: number;
}

export interface EpisodeSpecLike {
  title?: string;
  version?: string;
  biome?: string;
  sceneType?: string;
  fps?: number;
  totalFrames: number;
  width?: number;
  height?: number;
  aiImageGeneration?: boolean;
  lightingPreset?: string;
  cameraRail?: EpisodeCameraRailLike;
  threlteStage?: object;
  shots?: ReadonlyArray<{ id?: number | string; name?: string; a?: number; b?: number; light?: string }>;
  cues?: ReadonlyArray<EpisodeCueLike>;
  dialogueCues?: ReadonlyArray<EpisodeCueLike>;
  motionCues?: ReadonlyArray<EpisodeCueLike>;
  beats?: ReadonlyArray<EpisodeCueLike>;
  beatFrames?: ReadonlyArray<number>;
  audioMixPath?: string;
}

export interface EpisodeContactSheetResult extends ContactSheetPlan {
  ffmpegFilter: string;
  outputPattern: string;
}

export interface EpisodeMotionValidationResult {
  ok: boolean;
  durationSeconds: number;
  fps: number;
  glide: GlideReport;
  cues: CueValidation;
  resolvedCues: readonly ResolvedCue[];
  contactFrames: number[];
  sampleVisemeFrame: number;
}

export type MotionModule = typeof import('@konoha/motion', { with: { 'resolution-mode': 'import' } });

export function loadMotionModule(): MotionModule {
  return require('@konoha/motion') as MotionModule;
}

function addCueStartFrames(
  cues: ReadonlyArray<EpisodeCueLike> | undefined,
  fps: number,
  clampFrame: (f: number) => number,
  out: Set<number>
): void {
  for (const cue of Array.isArray(cues) ? cues : []) {
    if (!cue || typeof cue !== 'object') continue;
    if (typeof cue.frame === 'number' && Number.isFinite(cue.frame)) {
      out.add(clampFrame(cue.frame));
    } else if (typeof cue.startFrame === 'number' && Number.isFinite(cue.startFrame)) {
      out.add(clampFrame(cue.startFrame));
    } else if (typeof cue.start === 'number' && Number.isFinite(cue.start)) {
      out.add(clampFrame(Math.round(cue.start * fps)));
    } else if (typeof cue.at === 'number' && Number.isFinite(cue.at)) {
      out.add(clampFrame(Math.round(cue.at * fps)));
    } else if (typeof cue.time === 'number' && Number.isFinite(cue.time)) {
      out.add(clampFrame(Math.round(cue.time * fps)));
    }
  }
}

export function extractContactFrames(spec: EpisodeSpecLike): number[] {
  if (!spec || !Number.isInteger(spec.totalFrames) || spec.totalFrames <= 0) {
    throw new Error('extractContactFrames requires a spec with positive integer totalFrames');
  }

  const { MOTION_LIMITS } = loadMotionModule();
  const maxFrame = spec.totalFrames - 1;
  const fps = Number.isFinite(spec.fps) && Number(spec.fps) > 0 ? Number(spec.fps) : MOTION_LIMITS.defaultFps;
  const clampFrame = (frame: number): number => Math.min(maxFrame, Math.max(0, Math.round(frame)));
  const frames = new Set<number>([0, maxFrame]);

  for (const shot of Array.isArray(spec.shots) ? spec.shots : []) {
    if (shot && typeof shot.a === 'number' && Number.isFinite(shot.a) && shot.a >= 0 && shot.a < spec.totalFrames) {
      frames.add(clampFrame(shot.a));
    }
  }

  addCueStartFrames(spec.cues, fps, clampFrame, frames);
  addCueStartFrames(spec.dialogueCues, fps, clampFrame, frames);
  addCueStartFrames(spec.motionCues, fps, clampFrame, frames);

  for (const beat of Array.isArray(spec.beats) ? spec.beats : []) {
    if (!beat || typeof beat !== 'object') continue;
    if (typeof beat.frame === 'number' && Number.isFinite(beat.frame)) frames.add(clampFrame(beat.frame));
    if (typeof beat.start === 'number' && Number.isFinite(beat.start)) frames.add(clampFrame(Math.round(beat.start * fps)));
    if (typeof beat.end === 'number' && Number.isFinite(beat.end)) frames.add(clampFrame(Math.round(beat.end * fps) - 1));
  }

  if (Array.isArray(spec.beatFrames)) {
    for (const frame of spec.beatFrames) {
      if (typeof frame === 'number' && Number.isFinite(frame)) frames.add(clampFrame(frame));
    }
  }

  return [...frames].sort((a, b) => a - b);
}

/** Build a deterministic `@konoha/motion` contact sheet plan with ffmpeg filter and output pattern. */
export function buildEpisodeContactSheetPlan(
  spec: EpisodeSpecLike,
  options: ContactSheetOptions = {}
): EpisodeContactSheetResult {
  if (!spec || !Number.isInteger(spec.totalFrames) || spec.totalFrames <= 0) {
    throw new Error('buildEpisodeContactSheetPlan requires a spec with positive integer totalFrames');
  }
  const { MOTION_LIMITS, planContactSheet, toFfmpegFilter, toFfmpegOutputPattern } = loadMotionModule();
  const fps = Number.isFinite(spec.fps) && Number(spec.fps) > 0 ? Number(spec.fps) : MOTION_LIMITS.defaultFps;
  const durationSeconds = spec.totalFrames / fps;
  const keyTimes = options.keyTimes ?? extractContactFrames(spec).map((f) => f / fps);
  const plan = planContactSheet(durationSeconds, fps, { ...options, keyTimes });
  return {
    ...plan,
    ffmpegFilter: toFfmpegFilter(plan),
    outputPattern: toFfmpegOutputPattern(plan),
  };
}

/** Convert an EpisodeSpec camera rail into a continuous-glide `@konoha/motion` CameraTrack. */
export function buildEpisodeCameraTrack(spec: EpisodeSpecLike): CameraTrack {
  if (!spec || !Number.isInteger(spec.totalFrames) || spec.totalFrames <= 0) {
    throw new Error('buildEpisodeCameraTrack requires a spec with positive integer totalFrames');
  }
  const { MOTION_LIMITS, trackFromWaypoints } = loadMotionModule();
  const fps = Number.isFinite(spec.fps) && Number(spec.fps) > 0 ? Number(spec.fps) : MOTION_LIMITS.defaultFps;
  const durationSeconds = spec.totalFrames / fps;
  const rail = spec.cameraRail;
  const rawKeyframes = Array.isArray(rail?.keyframes) ? rail.keyframes : [];
  const validKeyframes = rawKeyframes.filter(
    (k) => k && Array.isArray(k.position) && k.position.length === 3 && Array.isArray(k.target) && k.target.length === 3
  );

  const waypoints: Array<readonly [number, Vec3, Vec3, number?, number?]> = validKeyframes.length >= 2
    ? validKeyframes
        .map((k, idx) => {
          const t = typeof k.frame === 'number' && Number.isFinite(k.frame)
            ? k.frame / fps
            : idx === validKeyframes.length - 1
              ? durationSeconds
              : (idx / (validKeyframes.length - 1)) * durationSeconds;
          const pos: Vec3 = [Number(k.position![0]), Number(k.position![1]), Number(k.position![2])];
          const target: Vec3 = [Number(k.target![0]), Number(k.target![1]), Number(k.target![2])];
          const fov = typeof k.fov === 'number' && Number.isFinite(k.fov) ? k.fov : MOTION_LIMITS.defaultFov;
          const roll = typeof k.dutchDeg === 'number' && Number.isFinite(k.dutchDeg) ? k.dutchDeg : MOTION_LIMITS.defaultRoll;
          return [t, pos, target, fov, roll] as const;
        })
        .sort((a, b) => a[0] - b[0])
    : [
        [0, [-1.2, 1.35, 5.8] as Vec3, [0, 0.9, 0] as Vec3, 42, 0] as const,
        [durationSeconds, [1.2, 1.45, 5.2] as Vec3, [0, 0.9, 0] as Vec3, 40, 0] as const,
      ];

  return trackFromWaypoints(waypoints, {
    fps,
    ...(Array.isArray(rail?.impacts) ? { impacts: rail.impacts } : {}),
  });
}

/** Evaluate deterministic camera pose on a CameraTrack at `frameIndex / fps`. */
export function evaluateEpisodeCameraPose(track: CameraTrack, frameIndex: number, fps?: number): CameraPose {
  const { MOTION_LIMITS, poseAt } = loadMotionModule();
  const effectiveFps = typeof fps === 'number' && Number.isFinite(fps) && fps > 0
    ? fps
    : track.fps || MOTION_LIMITS.defaultFps;
  return poseAt(track, Math.max(0, frameIndex) / effectiveFps);
}

/** Validate continuous camera glide, word-timed cues, and viseme framing via `@konoha/motion`. */
export function validateEpisodeMotion(spec: EpisodeSpecLike): EpisodeMotionValidationResult {
  if (!spec || !Number.isInteger(spec.totalFrames) || spec.totalFrames <= 0) {
    throw new Error('validateEpisodeMotion requires a spec with positive integer totalFrames');
  }
  const {
    MOTION_LIMITS,
    resolveCues,
    timeToFrame,
    validateCues,
    validateGlide,
    visemeFrameIndex,
  } = loadMotionModule();
  const fps = Number.isFinite(spec.fps) && Number(spec.fps) > 0 ? Number(spec.fps) : MOTION_LIMITS.defaultFps;
  const durationSeconds = spec.totalFrames / fps;
  const track = buildEpisodeCameraTrack(spec);
  const glide = validateGlide(track);

  const rawCues = Array.isArray(spec.cues) ? spec.cues : (Array.isArray(spec.dialogueCues) ? spec.dialogueCues : []);
  const spokenCues: SpokenCue[] = [];
  for (let idx = 0; idx < rawCues.length; idx += 1) {
    const cue = rawCues[idx];
    if (!cue || typeof cue !== 'object') continue;
    const start = typeof cue.start === 'number' && Number.isFinite(cue.start)
      ? cue.start
      : typeof cue.startFrame === 'number' && Number.isFinite(cue.startFrame)
        ? cue.startFrame / fps
        : typeof cue.frame === 'number' && Number.isFinite(cue.frame)
          ? cue.frame / fps
          : undefined;
    const end = typeof cue.end === 'number' && Number.isFinite(cue.end) ? cue.end : undefined;
    if (start === undefined || end === undefined) continue;
    spokenCues.push({
      id: typeof cue.id === 'string' && cue.id ? cue.id : `cue_${idx + 1}`,
      speaker: typeof cue.speaker === 'string' && cue.speaker ? cue.speaker : 'narrator',
      start,
      end,
    });
  }

  const cues = validateCues(spokenCues, durationSeconds);
  const resolvedCues = resolveCues(spokenCues, fps, MOTION_LIMITS.maxCueLeadFrames);
  const contactFrames = extractContactFrames(spec);
  void timeToFrame(durationSeconds, fps);
  const sampleVisemeFrame = visemeFrameIndex(durationSeconds * 0.5, fps, spec.totalFrames);

  return {
    ok: glide.ok && cues.ok,
    durationSeconds,
    fps,
    glide,
    cues,
    resolvedCues,
    contactFrames,
    sampleVisemeFrame,
  };
}
