/**
 * 4-stem FFmpeg audio mastering adapter for Yamanaka v4 (`sai_audio_master`).
 * Applies [bgm][voices] sidechain ducking, 4-input amix, and EBU R128 loudness normalization,
 * falling back to deterministic `arena_combat/audio.ts` stems when external stem WAVs are absent.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import {
  describeAudio,
  renderBgmStem,
  renderCombatStem,
  renderEnergyStem,
  renderVoicesStem,
  toWav
} from './arena_combat/audio';
import type { ArenaCombatSpecV4, ArenaCueV4, FighterSpecV4 } from './arena_combat/schema';
import { swallow } from '../../swallowed_error';

const DEFAULT_SAMPLE_RATE = 44100;
const DEFAULT_CHANNELS = 2;

export type MasterStemName = 'voices' | 'combat_sfx' | 'ambient_sfx' | 'bgm';

export const MASTER_STEM_NAMES: readonly MasterStemName[] = Object.freeze([
  'voices',
  'combat_sfx',
  'ambient_sfx',
  'bgm'
]);

export interface AudioStemPaths {
  voices: string;
  combat_sfx: string;
  ambient_sfx: string;
  bgm: string;
}

export interface AudioMasterFfmpegOptions {
  voicesPath: string;
  combatSfxPath: string;
  ambientSfxPath: string;
  bgmPath: string;
  outputPath: string;
  voicesGain?: number;
  combatSfxGain?: number;
  ambientSfxGain?: number;
  bgmGain?: number;
  sidechainThreshold?: number;
  sidechainRatio?: number;
  sidechainAttack?: number;
  sidechainRelease?: number;
  sampleRate?: number;
  channels?: number;
}

export interface SaiAudioMasterOptions {
  outDir?: string;
  baseOutDir?: string;
  outputFileName?: string;
  spec?: Record<string, unknown>;
  stems?: Partial<AudioStemPaths>;
  resolveOutDir?: (state: Record<string, unknown>) => string;
  ffmpegBin?: string;
  ffmpegRunner?: (args: readonly string[]) => Promise<void>;
  voicesGain?: number;
  combatSfxGain?: number;
  ambientSfxGain?: number;
  bgmGain?: number;
  sidechainThreshold?: number;
  sidechainRatio?: number;
  sidechainAttack?: number;
  sidechainRelease?: number;
}

export interface SaiAudioMasterResult {
  masterAudioPath: string;
  mixAudioPath: string;
  stemPaths: AudioStemPaths;
  masteringBackend: 'ffmpeg';
  durationSeconds: number;
  sampleRate: number;
  channels: number;
  generatedFallbackStems: MasterStemName[];
  stageStatus: Record<string, string>;
}

function assertNonEmptyPath(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`buildAudioMasterFfmpegArgs requires a non-empty ${label}`);
  }
  return value;
}

function normalizePositiveGain(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function normalizePositiveNumber(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function buildAudioMasterFfmpegArgs(opts: AudioMasterFfmpegOptions): string[] {
  if (!opts || typeof opts !== 'object') {
    throw new Error('buildAudioMasterFfmpegArgs requires an options object');
  }
  const voicesPath = assertNonEmptyPath(opts.voicesPath, 'voicesPath');
  const combatSfxPath = assertNonEmptyPath(opts.combatSfxPath, 'combatSfxPath');
  const ambientSfxPath = assertNonEmptyPath(opts.ambientSfxPath, 'ambientSfxPath');
  const bgmPath = assertNonEmptyPath(opts.bgmPath, 'bgmPath');
  const outputPath = assertNonEmptyPath(opts.outputPath, 'outputPath');

  const sampleRate = Math.round(normalizePositiveNumber(opts.sampleRate, DEFAULT_SAMPLE_RATE));
  const channels = Math.round(normalizePositiveNumber(opts.channels, DEFAULT_CHANNELS));
  const channelLayout = channels === 1 ? 'mono' : 'stereo';

  const voicesGain = normalizePositiveGain(opts.voicesGain, 1.0);
  const combatGain = normalizePositiveGain(opts.combatSfxGain, 0.85);
  const ambientGain = normalizePositiveGain(opts.ambientSfxGain, 0.6);
  const bgmGain = normalizePositiveGain(opts.bgmGain, 0.45);

  const threshold = normalizePositiveNumber(opts.sidechainThreshold, 0.02);
  const ratio = normalizePositiveNumber(opts.sidechainRatio, 6);
  const attack = normalizePositiveNumber(opts.sidechainAttack, 20);
  const release = normalizePositiveNumber(opts.sidechainRelease, 250);

  const formatPrefix = `aformat=sample_fmts=fltp:sample_rates=${sampleRate}:channel_layouts=${channelLayout}`;
  const filterComplex = [
    `[0:a]${formatPrefix},volume=${voicesGain},asplit=2[voices][voices_mix]`,
    `[1:a]${formatPrefix},volume=${combatGain}[combat_sfx]`,
    `[2:a]${formatPrefix},volume=${ambientGain}[ambient_sfx]`,
    `[3:a]${formatPrefix},volume=${bgmGain}[bgm]`,
    `[bgm][voices]sidechaincompress=threshold=${threshold}:ratio=${ratio}:attack=${attack}:release=${release}[bgm_ducked]`,
    '[voices_mix][combat_sfx][ambient_sfx][bgm_ducked]amix=inputs=4:duration=longest:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11[mix]'
  ].join(';');

  return [
    '-y',
    '-loglevel', 'error',
    '-i', voicesPath,
    '-i', combatSfxPath,
    '-i', ambientSfxPath,
    '-i', bgmPath,
    '-filter_complex', filterComplex,
    '-map', '[mix]',
    '-ar', String(sampleRate),
    '-ac', String(channels),
    '-c:a', 'pcm_s16le',
    outputPath
  ];
}

function toAudioRenderSpec(rawSpec: Record<string, unknown>): ArenaCombatSpecV4 {
  const fps = Number(rawSpec.fps) > 0 ? Number(rawSpec.fps) : 24;
  const totalFrames = Number.isInteger(rawSpec.totalFrames) && Number(rawSpec.totalFrames) > 0
    ? Number(rawSpec.totalFrames)
    : fps;

  const rawCharacters = Array.isArray(rawSpec.characters) ? rawSpec.characters : [];
  const rawFighters = Array.isArray(rawSpec.fighters) ? rawSpec.fighters : [];
  const fighters: FighterSpecV4[] = rawFighters.length > 0
    ? (rawFighters as FighterSpecV4[])
    : rawCharacters.map((charItem, index) => {
        const rec = (charItem && typeof charItem === 'object' ? charItem : {}) as Record<string, unknown>;
        return {
          id: String(rec.id || `actor_${index}`),
          name: String(rec.name || `Actor ${index}`),
          species: 'generic',
          artSource: 'procedural_svg',
          palette: { primary: '#334155', secondary: '#475569', accent: '#38bdf8', skin: '#f1f5f9' },
          weapon: 'none',
          pitchShift: Number(rec.pitchShift) > 0 ? Number(rec.pitchShift) : 1,
          scale: 1,
          homeX: index % 2 === 0 ? 0.3 : 0.7
        };
      });

  const rawCues = Array.isArray(rawSpec.cues) ? rawSpec.cues : [];
  const cues: ArenaCueV4[] = rawCues.map((cueItem, index) => {
    const rec = (cueItem && typeof cueItem === 'object' ? cueItem : {}) as Record<string, unknown>;
    return {
      id: String(rec.id || `cue_${index}`),
      speaker: String(rec.speaker || fighters[0]?.id || 'speaker'),
      start: Number(rec.start) || 0,
      end: Number(rec.end) || 0,
      ...(typeof rec.ja === 'string' ? { ja: rec.ja } : {}),
      ...(typeof rec.voiceFile === 'string' ? { voiceFile: rec.voiceFile } : {})
    };
  });

  const beats = Array.isArray(rawSpec.beats) ? rawSpec.beats : [];

  return {
    title: String(rawSpec.title || 'Yamanaka Audio Master'),
    version: '4.0',
    biome: 'arena_combat',
    fps,
    totalFrames,
    width: Number(rawSpec.width) || 1280,
    height: Number(rawSpec.height) || 720,
    aiImageGeneration: false,
    layout: {
      bannerLeft: '',
      bannerRight: '',
      floorTint: '#1e293b',
      crowdSeed: 1,
      audienceRows: 1,
      audiencePerRow: 1
    },
    fighters,
    shots: [],
    beats: beats as ArenaCombatSpecV4['beats'],
    cues
  };
}

function renderAmbientFallbackStem(adaptedSpec: ArenaCombatSpecV4, rawSpec: Record<string, unknown>): Float32Array {
  const energy = renderEnergyStem(adaptedSpec);
  const { frames, sampleRate } = describeAudio(adaptedSpec);
  const motionCues = Array.isArray(rawSpec.motionCues) ? rawSpec.motionCues : [];

  let hasEnergy = false;
  for (let i = 0; i < energy.length; i += 1) {
    if (Math.abs(energy[i] as number) > 1e-5) {
      hasEnergy = true;
      break;
    }
  }
  if (hasEnergy && motionCues.length === 0) {
    return energy;
  }

  for (let frame = 0; frame < frames; frame += 1) {
    const t = frame / sampleRate;
    const roomAir = Math.sin(Math.PI * 2 * 96 * t) * 0.008 + Math.sin(Math.PI * 2 * 144 * t) * 0.005;
    energy[frame * 2] = (energy[frame * 2] as number) + roomAir;
    energy[frame * 2 + 1] = (energy[frame * 2 + 1] as number) + roomAir * 0.9;
  }

  for (const rawCue of motionCues) {
    if (!rawCue || typeof rawCue !== 'object') continue;
    const cue = rawCue as Record<string, unknown>;
    const startSec = typeof cue.start === 'number' && Number.isFinite(cue.start) ? cue.start : 0;
    const endSec = typeof cue.end === 'number' && Number.isFinite(cue.end) ? cue.end : startSec + 0.35;
    if (endSec <= startSec) continue;
    const startSample = Math.max(0, Math.round(startSec * sampleRate));
    const endSample = Math.min(frames, Math.round(endSec * sampleRate));
    const span = Math.max(1, endSample - startSample);
    for (let idx = startSample; idx < endSample; idx += 1) {
      const env = Math.sin((Math.PI * (idx - startSample)) / span) * 0.05;
      const tone = Math.sin(Math.PI * 2 * 220 * ((idx - startSample) / sampleRate)) * env;
      energy[idx * 2] = (energy[idx * 2] as number) + tone;
      energy[idx * 2 + 1] = (energy[idx * 2 + 1] as number) + tone;
    }
  }
  return energy;
}

async function runFfmpeg(ffmpegBin: string, args: readonly string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(ffmpegBin, [...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    const stderrChunks: Buffer[] = [];
    proc.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    proc.once('error', reject);
    proc.once('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      reject(new Error(`ffmpeg audio master failed (exit ${code}): ${stderr || 'unknown error'}`));
    });
  });
}

function assertValidWavOutput(filePath: string): void {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 44) {
    throw new Error(`Audio mastering output missing or truncated: ${filePath}`);
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(12);
    fs.readSync(fd, head, 0, 12, 0);
    if (head.subarray(0, 4).toString('ascii') !== 'RIFF' || head.subarray(8, 12).toString('ascii') !== 'WAVE') {
      throw new Error(`Audio mastering output is not a RIFF/WAVE file: ${filePath}`);
    }
  } finally {
    fs.closeSync(fd);
  }
}

export async function masterAudioStems(
  opts: AudioMasterFfmpegOptions & { ffmpegBin?: string; ffmpegRunner?: (args: readonly string[]) => Promise<void> }
): Promise<string> {
  for (const [label, filePath] of [
    ['voicesPath', opts.voicesPath],
    ['combatSfxPath', opts.combatSfxPath],
    ['ambientSfxPath', opts.ambientSfxPath],
    ['bgmPath', opts.bgmPath]
  ] as const) {
    const resolved = assertNonEmptyPath(filePath, label);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Audio stem file not found (${label}): ${resolved}`);
    }
  }

  fs.mkdirSync(path.dirname(opts.outputPath), { recursive: true });
  const tmpOut = path.join(path.dirname(opts.outputPath), `.tmp-${process.pid}-${Date.now()}-${path.basename(opts.outputPath)}`);
  const args = buildAudioMasterFfmpegArgs({ ...opts, outputPath: tmpOut });

  try {
    if (opts.ffmpegRunner) {
      await opts.ffmpegRunner(args);
    } else {
      await runFfmpeg(opts.ffmpegBin || 'ffmpeg', args);
    }
    assertValidWavOutput(tmpOut);
    fs.renameSync(tmpOut, opts.outputPath);
    return opts.outputPath;
  } catch (err) {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch (unlinkErr) {
      swallow(unlinkErr, 'video_v4_audio_master#cleanupTmpMix');
    }
    throw err;
  }
}

function resolveAudioAssetStems(rawAssets: unknown): Partial<AudioStemPaths> {
  if (!Array.isArray(rawAssets)) return {};
  const mapped: Partial<AudioStemPaths> = {};
  for (const item of rawAssets) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const role = String(rec.role || '').trim().toLowerCase();
    const candidatePath = typeof rec.localPath === 'string' && rec.localPath.trim()
      ? rec.localPath.trim()
      : typeof rec.assetUrl === 'string' && !/^https?:\/\//i.test(rec.assetUrl.trim())
        ? rec.assetUrl.trim()
        : '';
    if (!candidatePath || !fs.existsSync(candidatePath)) continue;
    if ((role === 'voices' || role === 'voice') && !mapped.voices) mapped.voices = candidatePath;
    else if ((role === 'combat_sfx' || role === 'combat') && !mapped.combat_sfx) mapped.combat_sfx = candidatePath;
    else if ((role === 'ambient_sfx' || role === 'ambient' || role === 'sfx') && !mapped.ambient_sfx) mapped.ambient_sfx = candidatePath;
    else if ((role === 'bgm' || role === 'music') && !mapped.bgm) mapped.bgm = candidatePath;
  }
  return mapped;
}

function mergeExternalStems(
  state: Record<string, unknown>,
  optionsStems: Partial<AudioStemPaths> | undefined
): Partial<AudioStemPaths> {
  const merged: Partial<AudioStemPaths> = resolveAudioAssetStems(state?.audioAssets);
  if (state?.audioStems && typeof state.audioStems === 'object') {
    Object.assign(merged, state.audioStems as Partial<AudioStemPaths>);
  }
  if (optionsStems) {
    Object.assign(merged, optionsStems);
  }
  return merged;
}

function resolveOrSynthesizeStem(
  stem: MasterStemName,
  provided: string | undefined,
  stemsDir: string,
  renderFallback: () => Float32Array,
  generatedFallbackStems: MasterStemName[]
): string {
  if (typeof provided === 'string' && provided.trim()) {
    const resolved = path.resolve(provided);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Provided ${stem} stem WAV does not exist: ${resolved}`);
    }
    return resolved;
  }
  const target = path.join(stemsDir, `${stem}.wav`);
  fs.writeFileSync(target, toWav(renderFallback()));
  generatedFallbackStems.push(stem);
  return target;
}

export function createSaiAudioMasterAdapter(options: SaiAudioMasterOptions = {}) {
  return async (state: Record<string, unknown>): Promise<SaiAudioMasterResult> => {
    const rawSpec = (state?.storySpec ?? options.spec) as Record<string, unknown> | undefined;
    if (!rawSpec || typeof rawSpec !== 'object') {
      throw new Error('sai_audio_master requires state.storySpec');
    }

    const threadId = typeof state?.threadId === 'string' && state.threadId.trim() ? state.threadId.trim() : 'episode';
    const outDir = options.resolveOutDir
      ? options.resolveOutDir(state)
      : options.outDir || path.join(options.baseOutDir || path.join(os.tmpdir(), 'konoha-yamanaka-v4'), threadId);
    const stemsDir = path.join(outDir, 'audio_stems');
    fs.mkdirSync(stemsDir, { recursive: true });

    const adaptedSpec = toAudioRenderSpec(rawSpec);
    const { durationSeconds } = describeAudio(adaptedSpec);
    const externalStems = mergeExternalStems(state, options.stems);
    const generatedFallbackStems: MasterStemName[] = [];

    const stemPaths: AudioStemPaths = {
      voices: resolveOrSynthesizeStem(
        'voices',
        externalStems.voices,
        stemsDir,
        () => renderVoicesStem(adaptedSpec).stem,
        generatedFallbackStems
      ),
      combat_sfx: resolveOrSynthesizeStem(
        'combat_sfx',
        externalStems.combat_sfx,
        stemsDir,
        () => renderCombatStem(adaptedSpec),
        generatedFallbackStems
      ),
      ambient_sfx: resolveOrSynthesizeStem(
        'ambient_sfx',
        externalStems.ambient_sfx,
        stemsDir,
        () => renderAmbientFallbackStem(adaptedSpec, rawSpec),
        generatedFallbackStems
      ),
      bgm: resolveOrSynthesizeStem(
        'bgm',
        externalStems.bgm,
        stemsDir,
        () => renderBgmStem(adaptedSpec),
        generatedFallbackStems
      )
    };

    const mixAudioPath = path.join(outDir, options.outputFileName || 'mix.wav');
    await masterAudioStems({
      voicesPath: stemPaths.voices,
      combatSfxPath: stemPaths.combat_sfx,
      ambientSfxPath: stemPaths.ambient_sfx,
      bgmPath: stemPaths.bgm,
      outputPath: mixAudioPath,
      ffmpegBin: options.ffmpegBin,
      ffmpegRunner: options.ffmpegRunner,
      voicesGain: options.voicesGain,
      combatSfxGain: options.combatSfxGain,
      ambientSfxGain: options.ambientSfxGain,
      bgmGain: options.bgmGain,
      sidechainThreshold: options.sidechainThreshold,
      sidechainRatio: options.sidechainRatio,
      sidechainAttack: options.sidechainAttack,
      sidechainRelease: options.sidechainRelease
    });

    return {
      masterAudioPath: mixAudioPath,
      mixAudioPath,
      stemPaths,
      masteringBackend: 'ffmpeg',
      durationSeconds,
      sampleRate: DEFAULT_SAMPLE_RATE,
      channels: DEFAULT_CHANNELS,
      generatedFallbackStems,
      stageStatus: { sai_audio_master: 'completed' }
    };
  };
}
