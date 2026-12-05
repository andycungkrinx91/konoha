/**
 * Render planning for the arena-combat scene.
 *
 * The work is split the way the prototype's film pipeline was: a pure plan that says exactly
 * what to produce and how, and a thin executor that writes those files. Everything here is a
 * function of the spec, so two runs of the same spec produce the same frame list, the same
 * seam frames and the same encode command.
 */

import type { ContactSheetPlan } from '@konoha/motion' with { 'resolution-mode': 'import' };
import type { ArenaCombatSpec } from './schema.js';
import { shotAtFrame, validateArenaCombatSpec } from './schema.js';
import { beatFrames, cameraAt, renderFrameSvg } from './svg.js';
import type { StemName } from './audio.js';
import { measureStem, mixStems, renderStems, renderVoicesStem, toWav, buildVoiceCueSheet, describeAudio } from './audio.js';

export interface RenderPlan {
  readonly title: string;
  readonly fps: number;
  readonly totalFrames: number;
  readonly durationSeconds: number;
  readonly width: number;
  readonly height: number;
  readonly framePattern: string;
  readonly audioFile: string;
  readonly videoFile: string;
  /** Frames where the shot changes, so a critic can review every cut by hand. */
  readonly seamFrames: readonly number[];
  /** Frames where a beat changes action. */
  readonly beatFrames: readonly number[];
  /** Frames the contact sheet must carry: seams, beats, plus the first and last frame. */
  readonly contactFrames: readonly number[];
  readonly audio: ReturnType<typeof describeAudio>;
  /** Stem file names, in mix order. */
  readonly stems: Readonly<Record<StemName, string>>;
  readonly mixFile: string;
  readonly encode: readonly string[];
  readonly ffmpegArgs: readonly string[];
  readonly contactSheetPlan?: {
    readonly columns: number;
    readonly rows: number;
    readonly intervalSeconds: number;
    readonly tileWidth: number;
    readonly fps: number;
    readonly frames: ContactSheetPlan['frames'];
    readonly ffmpegFilter: string;
    readonly outputPattern: string;
  };
}

/** Zero-padded frame name for the frames directory, matching the ffmpeg pattern. */
export function frameFileName(frame: number): string {
  return `frames/frame_${String(frame).padStart(5, '0')}.svg`;
}

/** Bare frame name, for a caller writing into its own frames directory. */
export function fileNameFor(frame: number): string {
  return `frame_${String(frame).padStart(5, '0')}.svg`;
}

function loadMotion(): typeof import('@konoha/motion', { with: { 'resolution-mode': 'import' } }) {
  return require('@konoha/motion') as typeof import('@konoha/motion', { with: { 'resolution-mode': 'import' } });
}

export function buildRenderPlan(spec: ArenaCombatSpec): RenderPlan {
  const validation = validateArenaCombatSpec(spec);
  if (!validation.ok) {
    throw new Error(`arena combat spec is invalid: ${validation.problems.join('; ')}`);
  }
  const { planContactSheet, toFfmpegFilter, toFfmpegOutputPattern, validateCues } = loadMotion();
  const cueCheck = validateCues(
    spec.cues.map((c) => ({ id: c.id, speaker: c.speaker, start: c.start, end: c.end })),
    validation.durationSeconds
  );
  if (!cueCheck.ok) {
    throw new Error(`arena combat cues failed motion timing: ${cueCheck.problems.join('; ')}`);
  }
  const seamFrames = spec.shots.map((shot) => shot.a).filter((frame) => frame < spec.totalFrames);
  const beats = beatFrames(spec);
  const contactFrames = [...new Set([0, ...seamFrames, ...beats, spec.totalFrames - 1])].sort((a, b) => a - b);
  const rawPlan = planContactSheet(validation.durationSeconds, spec.fps, {
    keyTimes: contactFrames.map((f) => f / spec.fps)
  });
  const contactSheetPlan = {
    ...rawPlan,
    ffmpegFilter: toFfmpegFilter(rawPlan),
    outputPattern: toFfmpegOutputPattern(rawPlan)
  };
  const audio = describeAudio(spec);
  const ffmpegArgs = [
    '-loglevel',
    'error',
    '-y',
    '-framerate',
    String(spec.fps),
    '-i',
    'frames/frame_%05d.svg',
    '-i',
    'mix.wav',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-ac',
    '2',
    '-shortest',
    'arena.mp4'
  ];
  return {
    title: spec.title,
    fps: spec.fps,
    totalFrames: spec.totalFrames,
    durationSeconds: validation.durationSeconds,
    width: spec.width,
    height: spec.height,
    framePattern: 'frames/frame_%05d.svg',
    audioFile: 'mix.wav',
    videoFile: 'arena.mp4',
    stems: { voices: 'voices.wav', combat_sfx: 'combat_sfx.wav', energy_sfx: 'energy_sfx.wav', bgm: 'bgm.wav' },
    mixFile: 'mix.wav',
    seamFrames,
    beatFrames: beats,
    contactFrames,
    audio,
    encode: [
      `pnpm exec konoha-prep-arena prepare <spec.json> <outDir>`,
      `ffmpeg ${ffmpegArgs.join(' ')}`
    ],
    ffmpegArgs,
    contactSheetPlan
  };
}

/** One frame's SVG, for a caller that writes or screenshots it. */
export function renderFrame(spec: ArenaCombatSpec, frame: number): string {
  if (!Number.isInteger(frame) || frame < 0 || frame >= spec.totalFrames) {
    throw new RangeError(`frame ${frame} is outside 0..${spec.totalFrames - 1}`);
  }
  return renderFrameSvg(spec, frame);
}

/**
 * Frames where the camera or the picture changes enough to be worth a human look: every
 * seam, every beat transition, the midpoint of each shot, and the last frame.
 */
export function reviewFrames(spec: ArenaCombatSpec): readonly number[] {
  const frames = new Set<number>([0]);
  for (const shot of spec.shots) {
    frames.add(shot.a);
    frames.add(Math.min(spec.totalFrames - 1, Math.floor((shot.a + shot.b) / 2)));
  }
  for (const frame of beatFrames(spec)) frames.add(frame);
  frames.add(spec.totalFrames - 1);
  return [...frames].sort((a, b) => a - b);
}

/** A contact sheet of the review frames, drawn as one SVG page per sheet. */
export function buildContactSheet(spec: ArenaCombatSpec, frames: readonly number[] = reviewFrames(spec)): string {
  const columns = 6;
  const rows = Math.max(1, Math.ceil(frames.length / columns));
  const cellWidth = 320;
  const cellHeight = Math.round((cellWidth * spec.height) / spec.width);
  const labelHeight = 26;
  const parts: string[] = [];
  frames.forEach((frame, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const x = column * cellWidth;
    const y = row * (cellHeight + labelHeight);
    const shot = shotAtFrame(spec, frame);
    const camera = cameraAt(spec, frame);
    const svg = renderFrameSvg(spec, frame)
      .replace(/^<svg[^>]*>/, '')
      .replace(/<\/svg>$/, '')
      .replace(/width="\d+" height="\d+"/, '')
      .replace(/<rect width="\d+" height="\d+" fill="url\(#sky\)"\/>/, '');
    parts.push(
      `<g transform="translate(${x} ${y}) scale(${round3(cellWidth / spec.width)})">${svg}</g>`,
      `<text x="${x + 6}" y="${y + cellHeight + 18}" font-family="monospace" font-size="12" fill="#eee">` +
        `#${frame} · shot ${shot.id} · ${shot.camera} · z${round3(camera.scale)}</text>`
    );
  });
  const width = columns * cellWidth;
  const height = rows * (cellHeight + labelHeight);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="#141018"/>`,
    ...parts,
    '</svg>'
  ].join('');
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export interface PreparedRender {
  readonly plan: RenderPlan;
  readonly frames: readonly { readonly frame: number; readonly fileName: string; readonly svg: string }[];
  readonly stems: Readonly<Record<StemName, Buffer>>;
  readonly mix: Buffer;
  readonly stemReports: readonly ReturnType<typeof measureStem>[];
  readonly voices: ReturnType<typeof renderVoicesStem>['report'];
  readonly contactSheet: string;
  readonly voiceCueSheet: ReturnType<typeof buildVoiceCueSheet>;
}

/**
 * Everything a render needs, as in-memory values. Keeping the file writing out of this
 * function is why the whole pipeline can be tested without touching a disk or a GPU.
 */
export function prepareRender(spec: ArenaCombatSpec): PreparedRender {
  const plan = buildRenderPlan(spec);
  const frames = [];
  for (let frame = 0; frame < spec.totalFrames; frame += 1) {
    frames.push({ frame, fileName: fileNameFor(frame), svg: renderFrameSvg(spec, frame) });
  }
  const stems = renderStems(spec);
  const wavs: Record<string, Buffer> = {};
  const reports = [];
  for (const name of Object.keys(stems) as StemName[]) {
    const stem = stems[name];
    wavs[name] = toWav(stem);
    reports.push(measureStem(stem, name));
  }
  return {
    plan,
    frames,
    stems: wavs as Readonly<Record<StemName, Buffer>>,
    mix: toWav(mixStems(stems)),
    stemReports: reports,
    voices: renderVoicesStem(spec).report,
    contactSheet: buildContactSheet(spec),
    voiceCueSheet: buildVoiceCueSheet(spec)
  };
}

/** The manifest a reviewer or the QA stage reads instead of the whole frame set. */
export function buildManifest(spec: ArenaCombatSpec, prepared: PreparedRender): string {
  const validation = validateArenaCombatSpec(spec);
  return JSON.stringify(
    {
      title: spec.title,
      version: spec.version,
      style: '2d_anime',
      biome: spec.biome,
      fps: spec.fps,
      totalFrames: spec.totalFrames,
      durationSeconds: validation.durationSeconds,
      resolution: `${spec.width}x${spec.height}`,
      artSources: validation.art,
      fighters: spec.fighters.map((fighter) => ({
        id: fighter.id,
        name: fighter.name,
        species: fighter.species,
        weapon: fighter.weapon,
        scale: fighter.scale,
        sourceType: 'procedural_svg'
      })),
      shots: spec.shots.map((shot) => ({
        id: shot.id,
        name: shot.name,
        frames: [shot.a, shot.b],
        seconds: [shot.a / spec.fps, shot.b / spec.fps],
        camera: shot.camera,
        light: shot.light
      })),
      seams: prepared.plan.seamFrames,
      reviewFrames: prepared.plan.contactFrames,
      storyboard: (spec.storyboard ?? []).map((panel) => ({
        panel: panel.panel,
        id: panel.id,
        scene: panel.scene,
        seconds: [panel.start, panel.end],
        frames: [Math.round(panel.start * spec.fps), Math.round(panel.end * spec.fps)],
        action: panel.action,
        ja: panel.ja ?? null
      })),
      audio: {
        sampleRate: prepared.plan.audio.sampleRate,
        channels: prepared.plan.audio.channels,
        frames: prepared.plan.audio.frames,
        durationSeconds: prepared.plan.audio.durationSeconds,
        stems: prepared.plan.stems,
        mix: prepared.plan.mixFile,
        stemReports: prepared.stemReports,
        voices: prepared.voices
      },
      voiceCues: prepared.voiceCueSheet,
      encode: prepared.plan.encode
    },
    null,
    2
  );
}
