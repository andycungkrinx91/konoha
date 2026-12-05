/**
 * Declarative 90-second arena-combat story spec for Yamanaka.
 *
 * The anime story schema covers river, sky and bridge biomes with duck and apprentice rigs;
 * a duel between two fighters needs a different contract, so it lives here rather than
 * stretching that one. Every fighter is drawn from a procedural SVG rig: no canonical
 * Sung Jinwoo or Naruto artwork is editable or licensed for this, so `resolveFighterArt`
 * refuses an unproven claim and falls back instead of failing the run.
 */

import {
  validateThrelteCinemaFields,
  type CameraRailEasing,
  type CameraRailKeyframe,
  type CameraRailSpec,
  type ThrelteLightingPreset,
  type ThrelteRenderMode,
  type ThrelteStageSpec
} from '../anime_story/story_schema.js';

export type ArenaBiome = 'arena_combat';
export type FighterSpecies = 'shadow_monarch' | 'shinobi' | 'generic';
export type ArtSourceKind = 'procedural_svg' | 'canon_editable';
export type CameraMove = 'wide_drift' | 'push_in' | 'track_left' | 'track_right' | 'low_angle';
export type BeatAction = 'idle' | 'dash' | 'strike' | 'guard' | 'impact' | 'recover' | 'ko';
export type WeaponKind = 'dagger' | 'kunai' | 'none';
export type StageLight = 'day' | 'dusk' | 'shadow';

/** The reference length the arena configuration is authored against. */
export const ARENA_COMBAT_DURATION_SECONDS = 90;

/** Licences that permit building a derivative character from a source. */
export const DERIVATIVE_LICENCES: readonly string[] = Object.freeze([
  'cc0-1.0',
  'public-domain',
  'cc-by-2.0',
  'cc-by-4.0'
]);

export interface FighterPalette {
  readonly primary: string;
  readonly secondary: string;
  readonly accent: string;
  readonly skin: string;
}

export interface ArenaFighterSpec {
  readonly id: string;
  readonly name: string;
  readonly species: FighterSpecies;
  /** What the caller believes the art source is; the resolver verifies it. */
  readonly artSource: ArtSourceKind;
  /** True only when an editable canonical asset is actually held. */
  readonly editableCanon?: boolean;
  /** Licence of that asset, in the normalised form the reference stage uses. */
  readonly licence?: string;
  readonly palette: FighterPalette;
  readonly weapon: WeaponKind;
  readonly pitchShift: number;
  /** Rig height multiplier, so a taller fighter reads as taller in frame. */
  readonly scale: number;
  /** Horizontal home position as a fraction of stage width. */
  readonly homeX: number;
}

export interface ArenaShotSpec {
  readonly id: number;
  readonly name: string;
  readonly a: number;
  readonly b: number;
  readonly camera: CameraMove;
  readonly light: StageLight;
}

export interface ArenaBeatSpec {
  readonly id: string;
  readonly actor: string;
  readonly action: BeatAction;
  readonly start: number;
  readonly end: number;
  /** Overrides the sound a beat would land on by default. */
  readonly sound?: BeatSound;
}

export interface ArenaCueSpec {
  readonly id: string;
  readonly speaker: string;
  readonly start: number;
  readonly end: number;
  /** The spoken line, in Japanese. */
  readonly ja?: string;
  /** PCM16 WAV to drop into the voices stem for this cue; omitted leaves the window empty. */
  readonly voiceFile?: string;
}

/** Which stem a beat's sound lands on. */
export type BeatSound = 'combat' | 'energy' | 'none';

/** One storyboard panel: a drawn scene beat the shots must cover. */
export interface ArenaStoryboardPanel {
  readonly id: string;
  readonly panel: number;
  readonly scene: string;
  readonly start: number;
  readonly end: number;
  readonly action: string;
  readonly ja?: string;
}

export interface ArenaLayoutSpec {
  readonly bannerLeft: string;
  readonly bannerRight: string;
  readonly floorTint: string;
  readonly crowdSeed: number;
  readonly audienceRows: number;
  readonly audiencePerRow: number;
}

export interface ArenaCombatSpec {
  readonly title: string;
  readonly version: '4.0';
  readonly biome: ArenaBiome;
  readonly fps: number;
  readonly totalFrames: number;
  readonly width: number;
  readonly height: number;
  readonly aiImageGeneration: false;
  readonly layout: ArenaLayoutSpec;
  readonly fighters: readonly ArenaFighterSpec[];
  readonly shots: readonly ArenaShotSpec[];
  readonly beats: readonly ArenaBeatSpec[];
  readonly cues: readonly ArenaCueSpec[];
  /** The storyboard this scene follows; when present it must cover the whole film. */
  readonly storyboard?: readonly ArenaStoryboardPanel[];
  readonly lightingPreset?: ThrelteLightingPreset;
  readonly cameraRail?: CameraRailSpec;
  readonly threlteStage?: ThrelteStageSpec;
}

export type {
  CameraRailEasing,
  CameraRailKeyframe,
  CameraRailSpec,
  ThrelteLightingPreset,
  ThrelteRenderMode,
  ThrelteStageSpec
};

export interface FighterArtResolution {
  readonly fighterId: string;
  readonly sourceType: 'procedural_svg';
  readonly reason: 'declared_procedural_svg' | 'no_editable_canonical_art' | 'licence_not_permitted';
}

export interface ArenaValidation {
  readonly ok: boolean;
  readonly problems: readonly string[];
  readonly durationSeconds: number;
  readonly frameCount: number;
  readonly art: readonly FighterArtResolution[];
}

const SLUG = /^[a-z][a-z0-9_]{1,47}$/;
const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;

/**
 * Resolve the art source for one fighter.
 *
 * A caller can claim canonical art; the resolver only honours the claim when the fighter
 * also declares editable access and a licence that permits a derivative. Nothing does for
 * the two requested fighters, so the documented outcome is the procedural rig, and the
 * reason is reported rather than swallowed so Inojin's QA can see why.
 */
export function resolveFighterArt(fighter: ArenaFighterSpec): FighterArtResolution {
  if (fighter.artSource === 'procedural_svg') {
    return { fighterId: fighter.id, sourceType: 'procedural_svg', reason: 'declared_procedural_svg' };
  }
  if (fighter.artSource === 'canon_editable') {
    const licence = String(fighter.licence || '').trim().toLowerCase();
    if (fighter.editableCanon !== true) {
      return { fighterId: fighter.id, sourceType: 'procedural_svg', reason: 'no_editable_canonical_art' };
    }
    if (!DERIVATIVE_LICENCES.includes(licence)) {
      return { fighterId: fighter.id, sourceType: 'procedural_svg', reason: 'licence_not_permitted' };
    }
  }
  return { fighterId: fighter.id, sourceType: 'procedural_svg', reason: 'no_editable_canonical_art' };
}

/** Deterministic integer hash, so a seed derived from text is stable across runs. */
export function hashSeed(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Mulberry32: small, and identical results for identical seeds on every platform. */
export function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function validateFighters(spec: ArenaCombatSpec, problems: string[]): void {
  const fighters = spec.fighters || [];
  if (fighters.length < 2) problems.push('arena_combat needs at least two fighters');
  const seen = new Set<string>();
  for (const fighter of fighters) {
    if (!SLUG.test(String(fighter.id || ''))) {
      problems.push(`Fighter id '${fighter.id}' must be lower_snake_case`);
    }
    if (seen.has(fighter.id)) problems.push(`Duplicate fighter id '${fighter.id}'`);
    seen.add(fighter.id);
    for (const key of ['primary', 'secondary', 'accent', 'skin'] as const) {
      if (!HEX_COLOUR.test(String(fighter.palette?.[key] || ''))) {
        problems.push(`Fighter ${fighter.id} palette.${key} must be a #rrggbb colour`);
      }
    }
    if (!(fighter.scale > 0)) problems.push(`Fighter ${fighter.id} scale must be positive`);
    if (!(fighter.homeX > 0 && fighter.homeX < 1)) {
      problems.push(`Fighter ${fighter.id} homeX must sit inside (0, 1)`);
    }
    if (!(fighter.pitchShift >= 0.5 && fighter.pitchShift <= 2)) {
      problems.push(`Fighter ${fighter.id} pitchShift must be within 0.5..2`);
    }
  }
}

function validateShots(spec: ArenaCombatSpec, problems: string[]): void {
  let cursor = 0;
  for (const shot of spec.shots || []) {
    if (!Number.isInteger(shot.a) || !Number.isInteger(shot.b) || shot.a >= shot.b) {
      problems.push(`Invalid shot interval [${shot.a}, ${shot.b}) on shot ${shot.id}`);
    }
    if (shot.a !== cursor) problems.push(`Timeline gap or overlap at frame ${cursor} before shot ${shot.id}`);
    cursor = Number.isFinite(shot.b) ? shot.b : cursor;
  }
  if (cursor !== spec.totalFrames) problems.push(`Shots cover ${cursor} frames instead of ${spec.totalFrames}`);
}

function validateBeats(spec: ArenaCombatSpec, problems: string[], durationSeconds: number): void {
  const ids = new Set((spec.fighters || []).map((fighter) => fighter.id));
  const lastEnd = new Map<string, number>();
  for (const beat of spec.beats || []) {
    if (!ids.has(beat.actor)) problems.push(`Beat ${beat.id} names unknown actor '${beat.actor}'`);
    if (!(beat.end > beat.start)) problems.push(`Beat ${beat.id} has an empty interval`);
    if (beat.start < 0 || beat.end > durationSeconds) {
      problems.push(`Beat ${beat.id} runs outside [0, ${durationSeconds}]`);
    }
    const previous = lastEnd.get(beat.actor) ?? 0;
    if (beat.start < previous) problems.push(`Beat ${beat.id} overlaps the previous beat for ${beat.actor}`);
    lastEnd.set(beat.actor, beat.end);
  }
}

function validateCues(spec: ArenaCombatSpec, problems: string[], durationSeconds: number): void {
  const ids = new Set((spec.fighters || []).map((fighter) => fighter.id));
  let previousEnd = 0;
  for (const cue of spec.cues || []) {
    if (!ids.has(cue.speaker)) problems.push(`Cue ${cue.id} names unknown speaker '${cue.speaker}'`);
    if (!(cue.end > cue.start) || cue.start < 0 || cue.end > durationSeconds) {
      problems.push(`Cue ${cue.id} interval [${cue.start}, ${cue.end}] is outside [0, ${durationSeconds}]`);
    }
    if (cue.start < previousEnd - 1e-3) problems.push(`Cue ${cue.id} overlaps the previous cue`);
    previousEnd = cue.end;
    if (cue.ja !== undefined && !String(cue.ja).trim()) {
      problems.push(`Cue ${cue.id} declares an empty ja line`);
    }
  }
}

/**
 * The storyboard is the scene authority: when one is supplied it must number its panels in
 * order and cover the film end to end, because a panel that no shot covers is a drawn beat
 * the renderer would silently skip.
 */
function validateStoryboard(spec: ArenaCombatSpec, problems: string[], durationSeconds: number): void {
  const panels = spec.storyboard;
  if (!panels) return;
  if (panels.length === 0) problems.push('storyboard is present but empty');
  let cursor = 0;
  panels.forEach((panel, index) => {
    if (panel.panel !== index + 1) {
      problems.push(`Panel ${panel.id} is numbered ${panel.panel}, expected ${index + 1}`);
    }
    if (!panel.scene) problems.push(`Panel ${panel.id} has no scene name`);
    if (!(panel.end > panel.start)) problems.push(`Panel ${panel.id} has an empty interval`);
    if (Math.abs(panel.start - cursor) > 1e-6) {
      problems.push(`Panel ${panel.id} starts at ${panel.start}s, expected ${cursor}s`);
    }
    cursor = panel.end;
  });
  if (Math.abs(cursor - durationSeconds) > 1e-6) {
    problems.push(`Storyboard covers ${cursor}s instead of ${durationSeconds}s`);
  }
}

/**
 * Validate a whole arena spec. Everything is checked before a frame is drawn, and every
 * problem is reported at once: a renderer that discovers a bad cue at frame 1800 has
 * already burned the run.
 */
export function validateArenaCombatSpec(spec: ArenaCombatSpec): ArenaValidation {
  const problems: string[] = [];
  if (!spec || spec.version !== '4.0') problems.push('ArenaCombatSpec requires version "4.0"');
  if (!spec) {
    return { ok: false, problems, durationSeconds: 0, frameCount: 0, art: [] };
  }
  if (spec.biome !== 'arena_combat') problems.push(`biome must be 'arena_combat', received '${spec.biome}'`);
  if (spec.aiImageGeneration !== false) {
    problems.push('arena_combat forbids external AI image generation (aiImageGeneration must be false)');
  }
  if (!Number.isInteger(spec.fps) || spec.fps <= 0) problems.push('fps must be a positive integer');
  if (!Number.isInteger(spec.totalFrames) || spec.totalFrames <= 0) {
    problems.push('totalFrames must be a positive integer');
  }
  if (!(spec.width > 0) || !(spec.height > 0)) problems.push('width and height must be positive');
  if (!spec.layout) problems.push('layout is required');
  if (problems.length > 0) {
    const art = (spec.fighters || []).map((fighter) => resolveFighterArt(fighter));
    return { ok: false, problems, durationSeconds: 0, frameCount: 0, art };
  }

  validateFighters(spec, problems);
  validateShots(spec, problems);
  const durationSeconds = spec.totalFrames / spec.fps;
  validateBeats(spec, problems, durationSeconds);
  validateCues(spec, problems, durationSeconds);
  validateStoryboard(spec, problems, durationSeconds);
  validateThrelteCinemaFields(spec, spec.totalFrames, problems);

  return {
    ok: problems.length === 0,
    problems,
    durationSeconds,
    frameCount: spec.totalFrames,
    art: spec.fighters.map((fighter) => resolveFighterArt(fighter))
  };
}

/** Which stem a beat's sound belongs on when the beat does not say. */
export function beatSoundFor(action: BeatAction): BeatSound {
  switch (action) {
    case 'strike':
    case 'impact':
    case 'guard':
    case 'ko':
      return 'combat';
    case 'dash':
    case 'recover':
      return 'energy';
    default:
      return 'none';
  }
}

/** The shot covering a frame. Shots are contiguous, so this never misses. */
export function shotAtFrame(spec: ArenaCombatSpec, frame: number): ArenaShotSpec {
  const clamped = Math.min(Math.max(frame, 0), spec.totalFrames - 1);
  for (const shot of spec.shots) {
    if (clamped >= shot.a && clamped < shot.b) return shot;
  }
  return spec.shots[spec.shots.length - 1] as ArenaShotSpec;
}

/** The action a fighter is playing at a time, defaulting to a settled idle. */
export function actionAtTime(spec: ArenaCombatSpec, fighterId: string, seconds: number): BeatAction {
  for (const beat of spec.beats) {
    if (beat.actor === fighterId && seconds >= beat.start && seconds < beat.end) return beat.action;
  }
  return 'idle';
}
