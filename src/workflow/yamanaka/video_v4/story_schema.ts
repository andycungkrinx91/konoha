/**
 * Declarative StorySpecV4 schema and deterministic validator for Yamanaka v4.
 * Supports multi-species procedural rigs, biomes, multi-speaker cues, and water physics.
 */

export type BiomeKind = 'river_meadow' | 'sky_tower' | 'village_bridge';
export type SpeciesKind = 'duckling' | 'mother_duck' | 'human_apprentice' | 'firefly' | 'prop';

export interface CharacterSpecV4 {
  readonly id: string;
  readonly name: string;
  readonly species: SpeciesKind;
  readonly sourceType: 'procedural_svg';
  readonly pitchShift?: number;
}

export interface ShotSpecV4 {
  readonly id: number;
  readonly name: string;
  readonly a: number;
  readonly b: number;
  readonly light: string;
}

export interface DialogueCueV4 {
  readonly id: string;
  readonly speaker: string;
  readonly start: number;
  readonly end: number;
}

export interface StorySpecV4 {
  readonly title: string;
  readonly version: '4.0';
  readonly biome: BiomeKind;
  readonly fps: number;
  readonly totalFrames: number;
  readonly aiImageGeneration: false;
  readonly waterWakePhysics: boolean;
  readonly characters: readonly CharacterSpecV4[];
  readonly shots: readonly ShotSpecV4[];
  readonly cues: readonly DialogueCueV4[];
}

export interface StoryValidationV4 {
  readonly ok: boolean;
  readonly problems: string[];
  readonly durationSeconds: number;
  readonly speakers: string[];
}

export function validateStorySpecV4(spec: StorySpecV4): StoryValidationV4 {
  const problems: string[] = [];
  if (!spec || spec.version !== '4.0') {
    problems.push('StorySpecV4 requires version "4.0"');
  }
  if (spec.aiImageGeneration !== false) {
    problems.push('StorySpecV4 forbids external AI image generation (aiImageGeneration must be false)');
  }
  if (!Number.isInteger(spec.fps) || spec.fps <= 0 || !Number.isInteger(spec.totalFrames) || spec.totalFrames <= 0) {
    problems.push('fps and totalFrames must be positive integers');
  }

  let cursor = 0;
  for (const shot of spec.shots || []) {
    if (!Number.isInteger(shot.a) || !Number.isInteger(shot.b) || shot.a >= shot.b) {
      problems.push(`Invalid shot interval [${shot.a}, ${shot.b}) on shot ${shot.id}`);
    }
    if (shot.a !== cursor) {
      problems.push(`Timeline gap or overlap at frame ${cursor} before shot ${shot.id}`);
    }
    cursor = shot.b;
  }
  if (cursor !== spec.totalFrames) {
    problems.push(`Shots cover ${cursor} frames instead of ${spec.totalFrames}`);
  }

  const charIds = new Set((spec.characters || []).map((c) => c.id));
  for (const c of spec.characters || []) {
    if (c.sourceType !== 'procedural_svg') {
      problems.push(`Character ${c.id} must use procedural_svg sourceType`);
    }
  }

  const durationSeconds = spec.fps > 0 ? spec.totalFrames / spec.fps : 0;
  const speakers = new Set<string>();
  let prevEnd = 0;
  for (const cue of spec.cues || []) {
    speakers.add(cue.speaker);
    if (!charIds.has(cue.speaker)) {
      problems.push(`Cue ${cue.id} references unknown speaker '${cue.speaker}'`);
    }
    if (cue.end <= cue.start || cue.start < 0 || cue.end > durationSeconds) {
      problems.push(`Cue ${cue.id} interval [${cue.start}, ${cue.end}] out of [0, ${durationSeconds}]`);
    }
    if (cue.start < prevEnd - 1e-3) {
      problems.push(`Cue ${cue.id} overlaps previous cue end ${prevEnd}`);
    }
    prevEnd = cue.end;
  }

  return {
    ok: problems.length === 0,
    problems,
    durationSeconds,
    speakers: [...speakers],
  };
}
