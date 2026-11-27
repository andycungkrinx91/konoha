/**
 * Arena-combat renderer: a config-driven 2D anime duel scene for Yamanaka v4.
 *
 * The v4 pipeline could validate a story spec but had nothing that turned one into frames,
 * so a 90-second arena scene had no path to a video. This module is that path and nothing
 * more: a declarative spec in, SVG frames plus a WAV and an ffmpeg command out. Every
 * fighter is a procedural rig, because no canonical Sung Jinwoo or Naruto artwork is
 * licensed for a derivative, and the spec validator refuses an art claim it cannot verify
 * instead of quietly rendering a look-alike.
 */

export {
  ARENA_COMBAT_DURATION_SECONDS,
  DERIVATIVE_LICENCES,
  actionAtTime,
  hashSeed,
  makeRandom,
  beatSoundFor,
  resolveFighterArt,
  shotAtFrame,
  validateArenaCombatSpec
} from './schema.js';
export type {
  ArenaBeatV4,
  BeatSound,
  StoryboardPanelV4,
  ArenaBiome,
  ArenaCombatSpecV4,
  ArenaCueV4,
  ArenaLayoutV4,
  ArenaShotV4,
  ArenaValidation,
  ArtSourceKind,
  BeatAction,
  CameraMove,
  CameraRailEasing,
  CameraRailKeyframe,
  CameraRailSpec,
  FighterArtResolution,
  FighterPalette,
  FighterSpecV4,
  FighterSpecies,
  StageLight,
  ThrelteLightingPreset,
  ThrelteRenderMode,
  ThrelteStageSpec,
  WeaponKind
} from './schema.js';

export { beatFrames, cameraAt, renderFrameSvg } from './svg.js';
export type { CameraState } from './svg.js';

export { AUDIO_CHANNELS, AUDIO_SAMPLE_RATE, STEM_GAINS, STEM_NAMES, actionAtSample, buildVoiceCueSheet, describeAudio, measureStem, mixStems, readPcm16Wav, renderBgmStem, renderCombatStem, renderEnergyStem, renderStems, renderVoicesStem, toPcm16, toWav, wrapWav } from "./audio.js";
export type { AudioBufferSpec, StemMixReport, StemName, VoiceCueSheetEntry, VoicesReport } from './audio.js';

export {
  buildContactSheet,
  buildManifest,
  buildRenderPlan,
  fileNameFor,
  frameFileName,
  prepareRender,
  renderFrame,
  reviewFrames
} from './pipeline.js';
export type { PreparedRender, RenderPlan } from './pipeline.js';

export { writePreparedRender } from './write.js';
export type { WrittenRender } from './write.js';
