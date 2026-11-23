/**
 * Deterministic audio for the arena-combat scene, produced as aligned stems.
 *
 * Four stems share one 90-second timeline so a mixer can balance them independently:
 * `voices`, `combat_sfx`, `energy_sfx` and `bgm`. Every stem is stereo and the same length as
 * the film, which is what makes them drop onto a timeline without trimming. `mixStems` sums
 * them with gains into a stereo master.
 *
 * The bed, the combat transients and the energy sweeps are computed from arithmetic, so the
 * output is reproducible and carries no third-party audio licence. A dialogue line is *not*
 * synthesised: a cue either points at a PCM16 WAV to place in the voices stem, or its window
 * stays empty and is reported, because inventing a character voice is a rights decision
 * rather than an engineering one.
 */

import fs from 'node:fs';
import type { ArenaCombatSpecV4, BeatAction } from './schema.js';
import { beatSoundFor } from './schema.js';

const SAMPLE_RATE = 44100;
const CHANNELS = 2;
const TAU = Math.PI * 2;
const BED_NOTES: readonly number[] = Object.freeze([110, 130.81, 146.83, 164.81, 196]);

export type StemName = 'voices' | 'combat_sfx' | 'energy_sfx' | 'bgm';

export const STEM_NAMES: readonly StemName[] = Object.freeze(['voices', 'combat_sfx', 'energy_sfx', 'bgm']);

/** Default balance for the master mix; voices lead, the bed sits well under them. */
export const STEM_GAINS: Readonly<Record<StemName, number>> = Object.freeze({
  voices: 1,
  combat_sfx: 0.85,
  energy_sfx: 0.6,
  bgm: 0.42
});

const IMPACT_FREQUENCY: Readonly<Record<BeatAction, number>> = Object.freeze({
  impact: 92,
  strike: 210,
  dash: 0,
  ko: 62,
  guard: 480,
  recover: 0,
  idle: 0
});

export interface AudioBufferSpec {
  readonly sampleRate: number;
  readonly channels: 2;
  readonly frames: number;
  readonly samples: number;
  readonly durationSeconds: number;
}

export interface StemMixReport {
  readonly stem: StemName;
  readonly peak: number;
  readonly nonSilent: boolean;
}

export interface VoicesReport {
  readonly placed: readonly string[];
  readonly empty: readonly string[];
}

/** Length and sample count shared by every stem. */
export function describeAudio(spec: ArenaCombatSpecV4): AudioBufferSpec {
  const durationSeconds = spec.totalFrames / spec.fps;
  const frames = Math.max(1, Math.round(durationSeconds * SAMPLE_RATE));
  return {
    sampleRate: SAMPLE_RATE,
    channels: CHANNELS,
    frames,
    samples: frames * CHANNELS,
    durationSeconds
  };
}

function emptyStem(spec: ArenaCombatSpecV4): Float32Array {
  return new Float32Array(describeAudio(spec).samples);
}

function put(stem: Float32Array, index: number, left: number, right: number): void {
  if (index < 0 || index * CHANNELS + 1 >= stem.length) return;
  stem[index * CHANNELS] = stem[index * CHANNELS] + left;
  stem[index * CHANNELS + 1] = stem[index * CHANNELS + 1] + right;
}

/**
 * Music bed: a slow arpeggio with a kick on the beat and a wide stereo image, so the arena
 * has weight without masking dialogue. The intensity rises across the film, following the
 * fight rather than looping flat.
 */
export function renderBgmStem(spec: ArenaCombatSpecV4): Float32Array {
  const stem = emptyStem(spec);
  const { frames } = describeAudio(spec);
  const total = Math.max(1, frames);
  for (let index = 0; index < frames; index += 1) {
    const seconds = index / SAMPLE_RATE;
    const progress = index / total;
    const beatPhase = seconds * 2;
    const noteIndex = Math.floor(beatPhase * 2) % BED_NOTES.length;
    const frequency = BED_NOTES[noteIndex] as number;
    const swell = 0.55 + 0.45 * Math.min(1, progress * 1.4);
    const strum = 0.3 + 0.7 * Math.max(0, 1 - (beatPhase % 1) * 1.7);
    const note = Math.sin(TAU * frequency * seconds) * 0.1 * strum * swell;
    const fifth = Math.sin(TAU * frequency * 1.5 * seconds + 0.4) * 0.06 * strum * swell;
    const sub = Math.sin(TAU * (frequency / 2) * seconds) * 0.05 * swell;
    const kickPhase = (seconds * 2) % 1;
    const kick = Math.sin(TAU * 54 * seconds) * Math.exp(-kickPhase * 18) * 0.22 * swell;
    const hatPhase = (seconds * 4) % 1;
    const hat = Math.exp(-hatPhase * 60) * 0.02;
    put(stem, index, note + fifth * 0.8 + sub + kick + hat, note + fifth * 1.2 + sub + kick + hat);
  }
  return stem;
}

/** Combat stem: one decaying transient per strike, impact, guard or knock-out beat. */
export function renderCombatStem(spec: ArenaCombatSpecV4): Float32Array {
  const stem = emptyStem(spec);
  const { frames } = describeAudio(spec);
  for (const beat of spec.beats) {
    if ((beat.sound ?? beatSoundFor(beat.action)) !== 'combat') continue;
    const frequency = IMPACT_FREQUENCY[beat.action];
    if (frequency === 0) continue;
    const startSample = Math.round(beat.start * SAMPLE_RATE);
    const decaySamples = Math.round(SAMPLE_RATE * 0.32);
    for (let offset = 0; offset < decaySamples; offset += 1) {
      const index = startSample + offset;
      if (index >= frames) break;
      const age = offset / SAMPLE_RATE;
      const decay = Math.exp(-offset / (SAMPLE_RATE * 0.07));
      const body = Math.sin(TAU * frequency * age) * decay * 0.5;
      const crack = Math.sin(TAU * frequency * 3.1 * age) * decay * decay * 0.18;
      const pan = 0.5 + ((offset / decaySamples) - 0.5) * 0.5;
      put(stem, index, (body + crack) * pan, (body + crack) * (1 - pan));
    }
  }
  return stem;
}

/** Energy stem: rising sweeps on dashes and recoveries, panned by the fighter's side. */
export function renderEnergyStem(spec: ArenaCombatSpecV4): Float32Array {
  const stem = emptyStem(spec);
  const { frames } = describeAudio(spec);
  const sideOf = new Map(spec.fighters.map((fighter) => [fighter.id, fighter.homeX <= 0.5 ? 0.28 : 0.72]));
  for (const beat of spec.beats) {
    if ((beat.sound ?? beatSoundFor(beat.action)) !== 'energy') continue;
    const startSample = Math.round(beat.start * SAMPLE_RATE);
    const lengthSamples = Math.max(1, Math.round((beat.end - beat.start) * SAMPLE_RATE));
    const pan = sideOf.get(beat.actor) ?? 0.5;
    for (let offset = 0; offset < lengthSamples; offset += 1) {
      const index = startSample + offset;
      if (index >= frames) break;
      const t = offset / lengthSamples;
      const age = offset / SAMPLE_RATE;
      const sweep = 180 + t * 900;
      const envelope = Math.sin(Math.PI * t) * (0.32 - t * 0.12);
      const tone = Math.sin(TAU * sweep * age) * envelope;
      const air = Math.sin(TAU * (sweep * 1.5) * age + 1.1) * envelope * 0.35;
      put(stem, index, (tone + air) * (1 - pan * 0.6), (tone + air) * (0.4 + pan * 0.6));
    }
  }
  return stem;
}

/** Read a PCM16 WAV into mono float samples at the stem rate, or throw a named reason. */
export function readPcm16Wav(filePath: string): { samples: Float32Array; sampleRate: number } {
  const buffer = fs.readFileSync(filePath);
  if (buffer.length < 44 || buffer.subarray(0, 4).toString('ascii') !== 'RIFF') {
    throw new Error(`voice file is not a RIFF WAV: ${filePath}`);
  }
  const channels = buffer.readUInt16LE(22);
  const sampleRate = buffer.readUInt32LE(24);
  const bits = buffer.readUInt16LE(34);
  if (bits !== 16) throw new Error(`voice file must be 16-bit PCM, received ${bits}-bit: ${filePath}`);
  if (channels < 1 || channels > 2) throw new Error(`voice file must be mono or stereo: ${filePath}`);
  const dataBytes = buffer.readUInt32LE(40);
  const frameCount = Math.floor(dataBytes / (channels * 2));
  const samples = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      sum += buffer.readInt16LE(44 + (frame * channels + channel) * 2) / 32768;
    }
    samples[frame] = sum / channels;
  }
  return { samples, sampleRate };
}

/**
 * Voices stem. A cue that names `voiceFile` is placed sample-accurately at its `start` and
 * truncated at its `end`, so a line cannot run over the next one; a cue with no file leaves
 * its window empty and is reported instead of being padded with a synthetic voice.
 */
export function renderVoicesStem(spec: ArenaCombatSpecV4): { stem: Float32Array; report: VoicesReport } {
  const stem = emptyStem(spec);
  const { frames } = describeAudio(spec);
  const placed: string[] = [];
  const empty: string[] = [];
  for (const cue of spec.cues) {
    if (!cue.voiceFile) {
      empty.push(cue.id);
      continue;
    }
    const source = readPcm16Wav(cue.voiceFile);
    const startSample = Math.round(cue.start * SAMPLE_RATE);
    const windowSamples = Math.max(1, Math.round((cue.end - cue.start) * SAMPLE_RATE));
    const step = source.sampleRate / SAMPLE_RATE;
    for (let offset = 0; offset < windowSamples; offset += 1) {
      const sourceIndex = Math.floor(offset * step);
      if (sourceIndex >= source.samples.length) break;
      const index = startSample + offset;
      if (index >= frames) break;
      const edge = Math.min(1, offset / (SAMPLE_RATE * 0.01), (windowSamples - offset) / (SAMPLE_RATE * 0.01));
      const value = (source.samples[sourceIndex] as number) * Math.max(0, edge);
      put(stem, index, value, value);
    }
    placed.push(cue.id);
  }
  return { stem, report: { placed, empty } };
}

/** Every stem for a spec, in the fixed order a mixer expects. */
export function renderStems(spec: ArenaCombatSpecV4): Readonly<Record<StemName, Float32Array>> {
  return {
    voices: renderVoicesStem(spec).stem,
    combat_sfx: renderCombatStem(spec),
    energy_sfx: renderEnergyStem(spec),
    bgm: renderBgmStem(spec)
  };
}

/** Sum stems with gains into one stereo master, soft-limited so the mix cannot clip. */
export function mixStems(
  stems: Readonly<Record<StemName, Float32Array>>,
  gains: Readonly<Record<StemName, number>> = STEM_GAINS
): Float32Array {
  const length = Math.max(...STEM_NAMES.map((name) => stems[name].length));
  const mixed = new Float32Array(length);
  for (const name of STEM_NAMES) {
    const gain = gains[name];
    const stem = stems[name];
    for (let index = 0; index < stem.length; index += 1) {
      mixed[index] = mixed[index] + stem[index] * gain;
    }
  }
  for (let index = 0; index < mixed.length; index += 1) {
    mixed[index] = Math.tanh(mixed[index] as number);
  }
  return mixed;
}

/** Stereo float samples as 16-bit little-endian PCM. */
export function toPcm16(samples: Float32Array): Buffer {
  const pcm = Buffer.alloc(samples.length * 2);
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index] as number));
    pcm.writeInt16LE(Math.round(clamped * 32767), index * 2);
  }
  return pcm;
}

/** Wrap 16-bit stereo PCM in a RIFF/WAVE container. */
export function wrapWav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * CHANNELS * 2, 28);
  header.writeUInt16LE(CHANNELS * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** A stem or master as a playable WAV file. */
export function toWav(samples: Float32Array): Buffer {
  return wrapWav(toPcm16(samples));
}

/** Peak and silence check for one stem, so QA can assert a stem is not accidentally empty. */
export function measureStem(stem: Float32Array, name: StemName = 'bgm'): StemMixReport {
  let peak = 0;
  for (let index = 0; index < stem.length; index += 1) {
    peak = Math.max(peak, Math.abs(stem[index] as number));
  }
  return { stem: name, peak, nonSilent: peak > 1e-4 };
}

export interface VoiceCueSheetEntry {
  readonly id: string;
  readonly speaker: string;
  readonly start: number;
  readonly end: number;
  readonly pitchShift: number;
  readonly ja: string;
  readonly voiceFile: string | null;
  readonly note: string;
}

/**
 * The voice handoff: timing, pitch and the Japanese line per cue. A cue without a recorded or
 * licensed take says so, so the gap is visible in the manifest rather than discovered in the
 * mix.
 */
export function buildVoiceCueSheet(spec: ArenaCombatSpecV4): readonly VoiceCueSheetEntry[] {
  const pitch = new Map(spec.fighters.map((fighter) => [fighter.id, fighter.pitchShift]));
  return spec.cues.map((cue) => ({
    id: cue.id,
    speaker: cue.speaker,
    start: cue.start,
    end: cue.end,
    pitchShift: pitch.get(cue.speaker) ?? 1,
    ja: String(cue.ja ?? '').trim(),
    voiceFile: cue.voiceFile ?? null,
    note: cue.voiceFile
      ? 'take placed in the voices stem at this window'
      : 'no take supplied: the voices stem is empty for this window until a licensed voice pass lands'
  }));
}

/** Beat action at a sample index. */
export function actionAtSample(spec: ArenaCombatSpecV4, fighterId: string, sampleIndex: number): BeatAction {
  const { sampleRate } = describeAudio(spec);
  const seconds = sampleIndex / sampleRate;
  for (const beat of spec.beats) {
    if (beat.actor === fighterId && seconds >= beat.start && seconds < beat.end) return beat.action;
  }
  return 'idle';
}

export const AUDIO_SAMPLE_RATE = SAMPLE_RATE;
export const AUDIO_CHANNELS = CHANNELS;
