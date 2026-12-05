/**
 * Expressive cinematic BGM and scene/shot-matched physical Foley synthesizer for Yamanaka.
 * Produces rich multi-voice harmonic scores with stereo room ambience plus realistic river/water
 * flow, splashes, footsteps/wading, forest breeze, birds, rain, and kinetic impacts.
 */

const SAMPLE_RATE = 44100;
const CHANNELS = 2;
const TAU = Math.PI * 2;

export type BgmMoodKind = 'warm_storybook' | 'dramatic' | 'epic_action' | 'cozy_study';

export interface CinematicBgmParams {
  readonly durationSeconds: number;
  readonly sceneType?: string;
  readonly biome?: string;
  readonly prompt?: string;
}

export interface FoleyShotInput {
  readonly startSec?: number;
  readonly endSec?: number;
  readonly a?: number;
  readonly b?: number;
  readonly name?: string;
  readonly description?: string;
  readonly actionBeat?: string;
  readonly visualAction?: string;
}

export interface FoleyMotionInput {
  readonly start?: number;
  readonly end?: number;
  readonly motion?: string;
}

export interface SceneFoleyParams {
  readonly durationSeconds: number;
  readonly fps?: number;
  readonly biome?: string;
  readonly sceneType?: string;
  readonly prompt?: string;
  readonly shots?: readonly FoleyShotInput[];
  readonly motionCues?: readonly FoleyMotionInput[];
}

function createRng(seed = 1337): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class BandpassBiquad {
  private b0 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;

  constructor(centerHz: number, q: number, sampleRate = SAMPLE_RATE) {
    const w0 = (TAU * Math.max(40, Math.min(sampleRate * 0.42, centerHz))) / sampleRate;
    const alpha = Math.sin(w0) / (2 * Math.max(0.25, q));
    const a0 = 1 + alpha;
    this.b0 = alpha / a0;
    this.b2 = -alpha / a0;
    this.a1 = (-2 * Math.cos(w0)) / a0;
    this.a2 = (1 - alpha) / a0;
  }

  process(x: number): number {
    const y = this.b0 * x + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

function addStereoSample(stem: Float32Array, idx: number, left: number, right: number): void {
  if (idx < 0 || idx * CHANNELS + 1 >= stem.length) return;
  stem[idx * CHANNELS] += left;
  stem[idx * CHANNELS + 1] += right;
}

export function resolveBgmMood(params: Omit<CinematicBgmParams, 'durationSeconds'>): BgmMoodKind {
  const ctx = `${params.sceneType || ''} ${params.biome || ''} ${params.prompt || ''}`.toLowerCase();
  if (/\b(combat|action|fight|duel|clash|chase|boss|battle)\b/i.test(ctx)) return 'epic_action';
  if (/\b(drama|storm|rain|sky_tower|midnight|sorrow|night)\b/i.test(ctx)) return 'dramatic';
  if (/\b(study|study_room|library|desk|indoor|mug)\b/i.test(ctx)) return 'cozy_study';
  return 'warm_storybook';
}

const MOOD_CHORDS: Readonly<Record<BgmMoodKind, readonly (readonly number[])[]>> = {
  // Fmaj7 -> C/E -> Dm7 -> Bbmaj7 (lush uplifting Ghibli-like pastoral progression)
  warm_storybook: [
    [174.61, 220.0, 261.63, 329.63],
    [164.81, 196.0, 261.63, 329.63],
    [146.83, 220.0, 261.63, 349.23],
    [116.54, 174.61, 220.0, 293.66]
  ],
  // Em -> Cmaj7 -> G -> Dsus4 (cinematic twilight depth)
  dramatic: [
    [164.81, 196.0, 246.94, 329.63],
    [130.81, 196.0, 246.94, 329.63],
    [196.0, 246.94, 293.66, 392.0],
    [146.83, 220.0, 293.66, 392.0]
  ],
  // Dm -> Bb -> Gm -> A (driving action score)
  epic_action: [
    [146.83, 220.0, 293.66, 349.23],
    [116.54, 174.61, 233.08, 293.66],
    [196.0, 233.08, 293.66, 392.0],
    [110.0, 164.81, 220.0, 277.18]
  ],
  // Fmaj9 -> Em7 -> Dm9 -> Cmaj9 (warm lofi electric piano)
  cozy_study: [
    [174.61, 220.0, 261.63, 329.63, 392.0],
    [164.81, 196.0, 246.94, 293.66, 369.99],
    [146.83, 220.0, 261.63, 329.63, 349.23],
    [130.81, 196.0, 246.94, 293.66, 329.63]
  ]
};

export function renderCinematicBgmStem(params: CinematicBgmParams): Float32Array {
  const durationSec = Math.max(0.5, Number(params.durationSeconds) || 4);
  const frames = Math.max(1, Math.round(durationSec * SAMPLE_RATE));
  const stem = new Float32Array(frames * CHANNELS);
  const mood = resolveBgmMood(params);
  const chords = MOOD_CHORDS[mood];
  const barDuration = mood === 'epic_action' ? 1.5 : 2.0;
  const subStep = mood === 'epic_action' ? 0.25 : 0.5;
  const delayL = new Float32Array(Math.round(SAMPLE_RATE * 0.043));
  const delayR = new Float32Array(Math.round(SAMPLE_RATE * 0.067));
  let ptrL = 0;
  let ptrR = 0;

  for (let i = 0; i < frames; i += 1) {
    const t = i / SAMPLE_RATE;
    const barIdx = Math.floor(t / barDuration) % chords.length;
    const nextBarIdx = (barIdx + 1) % chords.length;
    const barPos = (t % barDuration) / barDuration;
    const chord = chords[barIdx];
    const nextChord = chords[nextBarIdx];

    // Smooth crossfaded string pad across the chord progression
    let padL = 0;
    let padR = 0;
    const cross = barPos > 0.88 ? (barPos - 0.88) / 0.12 : 0;
    for (let v = 0; v < chord.length; v += 1) {
      const freq = chord[v] * (1 - cross) + nextChord[v % nextChord.length] * cross;
      const pan = (v / Math.max(1, chord.length - 1)) * 0.6 + 0.2;
      const detune = Math.sin(TAU * (freq * 1.0025) * t + v) + Math.sin(TAU * (freq * 0.9975) * t);
      const voice = (Math.sin(TAU * freq * t) + 0.28 * detune + 0.15 * Math.sin(TAU * freq * 2 * t)) * 0.032;
      padL += voice * (1 - pan * 0.5);
      padR += voice * (0.5 + pan * 0.5);
    }

    // Warm plucked acoustic arpeggio + expressive soprano motif
    const arpIdx = Math.floor(t / subStep);
    const arpLocalT = t - arpIdx * subStep;
    const arpFreq = chord[arpIdx % chord.length] * (arpIdx % 4 === 3 ? 2 : 1);
    const pluckEnv = Math.exp(-arpLocalT * (mood === 'epic_action' ? 6.5 : 3.2)) * Math.min(1, arpLocalT / 0.012);
    const pluck = (Math.sin(TAU * arpFreq * t) + 0.36 * Math.sin(TAU * arpFreq * 2 * t) * Math.exp(-arpLocalT * 6)) * pluckEnv * 0.095;
    const arpPan = 0.32 + 0.36 * ((arpIdx % 3) / 2);

    const beatOsc = Math.sin(TAU * (t / (barDuration * 2)));
    const motifStep = Math.floor(t / (subStep * 2));
    const motifLocalT = t - motifStep * (subStep * 2);
    const motifFreq = chord[(motifStep + 1) % chord.length] * 2;
    const motifEnv = Math.sin(Math.min(1, motifLocalT / (subStep * 2)) * Math.PI) * Math.exp(-motifLocalT * 1.1);
    const flute = Math.sin(TAU * motifFreq * (1 + 0.003 * Math.sin(TAU * 4.8 * t)) * t) * motifEnv * (0.045 + 0.02 * Math.max(0, beatOsc));

    // Warm sub bass & soft brushed pulse
    const bassFreq = chord[0] * 0.5;
    const bassEnv = 0.72 + 0.28 * Math.exp(-((t % barDuration) * 2.2));
    const bass = Math.sin(TAU * bassFreq * t) * 0.08 * bassEnv;

    const kickAmt = mood === 'epic_action' ? 0.19 : mood === 'dramatic' ? 0.09 : 0.045;
    const kickPhase = t % subStep;
    const kick = Math.sin(TAU * (52 + 45 * Math.exp(-kickPhase * 28)) * kickPhase) * Math.exp(-kickPhase * 16) * kickAmt;

    // Fade in/out envelope & dynamic phrase breath
    const fadeIn = Math.min(1, t / 0.45);
    const fadeOut = Math.min(1, (durationSec - t) / 0.75);
    const masterEnv = Math.max(0, Math.min(fadeIn, fadeOut)) * (0.85 + 0.15 * Math.sin((t / durationSec) * Math.PI));

    const dryL = (padL + pluck * (1 - arpPan * 0.45) + flute * 0.92 + bass + kick) * masterEnv;
    const dryR = (padR + pluck * (0.55 + arpPan * 0.45) + flute * 1.08 + bass + kick) * masterEnv;

    const wetL = delayL[ptrL];
    const wetR = delayR[ptrR];
    delayL[ptrL] = dryL * 0.36 + wetR * 0.28;
    delayR[ptrR] = dryR * 0.36 + wetL * 0.28;
    ptrL = (ptrL + 1) % delayL.length;
    ptrR = (ptrR + 1) % delayR.length;

    addStereoSample(stem, i, dryL + wetL * 0.34, dryR + wetR * 0.34);
  }
  return stem;
}

function addFootstepBurst(
  stem: Float32Array,
  startSec: number,
  isWaterWade: boolean,
  pan: number,
  rand: () => number,
  frames: number
): void {
  const startIdx = Math.round(startSec * SAMPLE_RATE);
  const len = Math.round((isWaterWade ? 0.24 : 0.14) * SAMPLE_RATE);
  const bp = new BandpassBiquad(isWaterWade ? 980 : 620, 1.4);
  for (let o = 0; o < len; o += 1) {
    const idx = startIdx + o;
    if (idx >= frames) break;
    const age = o / SAMPLE_RATE;
    const thump = Math.sin(TAU * (82 - age * 190) * age) * Math.exp(-age * 36) * 0.14;
    const env = Math.exp(-age * (isWaterWade ? 14 : 26));
    const grain = bp.process((rand() * 2 - 1) * env) * (isWaterWade ? 0.24 : 0.15);
    const sig = thump + grain;
    addStereoSample(stem, idx, sig * (1 - pan * 0.55), sig * (0.45 + pan * 0.55));
  }
}

function addWaterSplashBurst(stem: Float32Array, startSec: number, pan: number, rand: () => number, frames: number): void {
  const startIdx = Math.round(startSec * SAMPLE_RATE);
  const len = Math.round(0.42 * SAMPLE_RATE);
  const bpLow = new BandpassBiquad(520, 1.1);
  const bpHigh = new BandpassBiquad(1850, 1.6);
  for (let o = 0; o < len; o += 1) {
    const idx = startIdx + o;
    if (idx >= frames) break;
    const age = o / SAMPLE_RATE;
    const n = rand() * 2 - 1;
    const splashEnv = Math.exp(-age * 7.5) * Math.min(1, age / 0.015);
    const droplet = Math.sin(TAU * (460 + age * 1450) * age) * Math.exp(-age * 19) * 0.06;
    const sig = (bpLow.process(n) * 0.22 + bpHigh.process(n) * 0.16) * splashEnv + droplet;
    addStereoSample(stem, idx, sig * (1 - pan * 0.5), sig * (0.5 + pan * 0.5));
  }
}

function addBirdChirp(stem: Float32Array, startSec: number, pan: number, baseHz: number, frames: number): void {
  const startIdx = Math.round(startSec * SAMPLE_RATE);
  const len = Math.round(0.16 * SAMPLE_RATE);
  for (let o = 0; o < len; o += 1) {
    const idx = startIdx + o;
    if (idx >= frames) break;
    const norm = o / len;
    const f = baseHz + Math.sin(norm * Math.PI) * 750;
    const env = Math.sin(norm * Math.PI) * Math.exp(-norm * 1.4) * 0.042;
    const sig = Math.sin(TAU * f * (o / SAMPLE_RATE)) * env;
    addStereoSample(stem, idx, sig * (1 - pan * 0.6), sig * (0.4 + pan * 0.6));
  }
}

export function renderSceneFoleyStem(params: SceneFoleyParams): Float32Array {
  const durationSec = Math.max(0.5, Number(params.durationSeconds) || 4);
  const fps = params.fps && params.fps > 0 ? params.fps : 24;
  const frames = Math.max(1, Math.round(durationSec * SAMPLE_RATE));
  const stem = new Float32Array(frames * CHANNELS);
  const rand = createRng(Math.round(durationSec * 97) + 42);
  const ctxText = `${params.biome || ''} ${params.sceneType || ''} ${params.prompt || ''}`.toLowerCase();

  const hasWater = /\b(river|water|stream|pond|lake|swim|paddle|duck|bridge|canal|waterfall|ocean)\b/i.test(ctxText);
  const hasRain = /\b(rain|storm|drizzle|wet)\b/i.test(ctxText);
  const hasWind = /\b(wind|forest|meadow|afternoon|sunset|village|park|outdoor|sky|garden)\b/i.test(ctxText) || hasWater;
  const hasWalking = /\b(walk|walking|step|steps|stroll|follow|go\s+home|march|journey|duck|run)\b/i.test(ctxText)
    || (params.motionCues || []).some((m) => /\b(walk|run|dash|move)\b/i.test(String(m.motion || '')));

  // Continuous physical river water flow, rain, and airy wind bed
  const riverLow = new BandpassBiquad(340, 0.95);
  const riverMid = new BandpassBiquad(1150, 1.3);
  const riverAir = new BandpassBiquad(2850, 1.5);
  const windBp = new BandpassBiquad(560, 1.1);
  let brown = 0;

  for (let i = 0; i < frames; i += 1) {
    const t = i / SAMPLE_RATE;
    const white = rand() * 2 - 1;
    brown = (brown + 0.04 * white) / 1.04;
    let left = brown * 0.035;
    let right = brown * 0.035;

    if (hasWater) {
      const flowLfoL = 0.68 + 0.32 * Math.sin(TAU * 0.31 * t + 0.4);
      const flowLfoR = 0.68 + 0.32 * Math.sin(TAU * 0.27 * t + 1.9);
      const babble = riverLow.process(white) * 0.14 + riverMid.process(white) * 0.09 + riverAir.process(white) * 0.045;
      left += babble * flowLfoL;
      right += babble * flowLfoR;
    }
    if (hasRain) {
      const patter = (rand() > 0.996 ? (rand() * 0.22) : 0);
      const rain = riverAir.process(white) * 0.18 + patter;
      left += rain;
      right += rain * 0.96;
    }
    if (hasWind) {
      const gust = 0.45 + 0.55 * Math.sin(TAU * 0.14 * t + 0.7);
      const wind = windBp.process(white) * 0.055 * gust;
      left += wind * 1.05;
      right += wind * 0.92;
    }
    const edgeFade = Math.min(1, t / 0.25, (durationSec - t) / 0.35);
    addStereoSample(stem, i, left * edgeFade, right * edgeFade);
  }

  addStochasticWaterDroplets(stem, durationSec, hasWater, rand, frames);
  if (hasWind && !hasRain) {
    for (let t = 1.1; t < durationSec - 0.6; t += 3.4) {
      addBirdChirp(stem, t, 0.25 + (t % 2) * 0.5, 2400 + (t * 170) % 700, frames);
      addBirdChirp(stem, t + 0.22, 0.25 + (t % 2) * 0.5, 2750, frames);
    }
  }
  addShotFoleyEvents(stem, params.shots || [], fps, durationSec, hasWater, hasWalking, rand, frames);
  return stem;
}

function addStochasticWaterDroplets(
  stem: Float32Array,
  durationSec: number,
  hasWater: boolean,
  rand: () => number,
  frames: number
): void {
  if (!hasWater) return;
  for (let t = 0.4; t < durationSec - 0.5; t += 0.85) {
    if (rand() <= 0.35) continue;
    const bubbleStart = Math.round((t + rand() * 0.35) * SAMPLE_RATE);
    const f0 = 420 + rand() * 520;
    const pan = 0.2 + rand() * 0.6;
    for (let o = 0; o < Math.round(SAMPLE_RATE * 0.08); o += 1) {
      const age = o / SAMPLE_RATE;
      const b = Math.sin(TAU * (f0 + age * 2100) * age) * Math.exp(-age * 42) * 0.038;
      if (bubbleStart + o < frames) addStereoSample(stem, bubbleStart + o, b * (1 - pan * 0.5), b * (0.5 + pan * 0.5));
    }
  }
}

function addShotFoleyEvents(
  stem: Float32Array,
  shots: NonNullable<SceneFoleyParams['shots']>,
  fps: number,
  durationSec: number,
  hasWater: boolean,
  hasWalking: boolean,
  rand: () => number,
  frames: number
): void {
  const stepInterval = 0.54;
  for (let idx = 0; idx < shots.length; idx += 1) {
    const s = shots[idx];
    const startSec = typeof s.startSec === 'number' ? s.startSec : (typeof s.a === 'number' ? s.a / fps : 0);
    const endSec = typeof s.endSec === 'number' ? s.endSec : (typeof s.b === 'number' ? s.b / fps : startSec + 2);
    const shotText = `${s.name || ''} ${s.description || ''} ${s.actionBeat || ''} ${s.visualAction || ''}`.toLowerCase();
    const shotWater = hasWater || /\b(river|water|splash|swim|paddle|ripple)\b/i.test(shotText);
    const shotSteps = hasWalking || /\b(walk|step|run|move|paddle|swim|follow)\b/i.test(shotText);
    if (shotWater && idx > 0) {
      addWaterSplashBurst(stem, startSec + 0.08, idx % 2 === 0 ? 0.35 : 0.65, rand, frames);
    }
    if (!shotSteps) continue;
    for (let st = startSec + 0.15, stepNum = 0; st < endSec - 0.15; st += stepInterval, stepNum += 1) {
      addFootstepBurst(stem, st, shotWater, stepNum % 2 === 0 ? 0.36 : 0.64, rand, frames);
    }
  }
  if (shots.length === 0 && hasWalking) {
    for (let st = 0.2, stepNum = 0; st < durationSec - 0.2; st += stepInterval, stepNum += 1) {
      addFootstepBurst(stem, st, hasWater, stepNum % 2 === 0 ? 0.36 : 0.64, rand, frames);
    }
  }
}
