/**
 * Real multi-speaker TTS synthesis, LLM dialogue translation, and FFmpeg
 * timed audio mastering for Yamanaka (`sai_audio_master`).
 */

import * as fs from 'fs';
import * as path from 'path';
import * as modelRouter from '../../../mcp/three_asset/model_router';
import type { StoryAudioEngine, StoryAudioLanguage, StoryDialogueCue, StoryDubLanguage, AnimeStorySpec } from './story_schema';
import type { Mp3PmFetchedAudio } from '../../../mcp/three_asset/mp3pm_audio_fetcher';
import {
  AUDIO_CHANNELS as CHANNELS,
  AUDIO_SAMPLE_RATE as SAMPLE_RATE,
  isRiffWave,
  renderFallbackVoiceWav,
  resolveBinary,
  resolvePiperModel,
  runExternalTtsAttempt,
  spawnCli
} from './audio_mix_utils';
import {
  localizeFallbackCues,
  needsCueLocalization,
  prepareEpisodeSoundBedStems,
  resolveSpeakerPitchRatio
} from './audio_localization';

export const LANGUAGE_DISPLAY_NAMES: Readonly<Record<StoryAudioLanguage, string>> = Object.freeze({ en: 'English', id: 'Indonesian', ja: 'Japanese' });
export const DEFAULT_VOICE_BY_LANGUAGE: Readonly<Record<StoryAudioLanguage, readonly string[]>> = Object.freeze({
  en: ['en-US-AriaNeural', 'en-US-GuyNeural'],
  id: ['id-ID-GadisNeural', 'id-ID-ArdiNeural'],
  ja: ['ja-JP-NanamiNeural', 'ja-JP-KeitaNeural'],
});
export const DEFAULT_PIPER_VOICE_BY_LANGUAGE: Readonly<Record<StoryAudioLanguage, string>> = Object.freeze({ en: 'piper-en-amy', id: 'piper-id-news', ja: 'piper-ja-kokoro' });

export interface CueAudioSynthOptions {
  readonly language?: StoryAudioLanguage;
  readonly engine?: StoryAudioEngine;
  readonly voice?: string;
  readonly voiceMap?: Readonly<Record<string, string>>;
  readonly speakerIndex?: number;
  readonly outDir: string;
  readonly fileName?: string;
  readonly offline?: boolean;
  readonly strict?: boolean;
  readonly edgeTtsBin?: string;
  readonly piperBin?: string;
  readonly piperModelPath?: string;
  readonly gttsBin?: string;
  readonly ffmpegBin?: string;
  readonly pathEnv?: string;
  readonly timeoutMs?: number;
  readonly pitchShift?: number;
  readonly skipEdgeTts?: boolean;
  readonly skipPiper?: boolean;
}

export interface CueAudioSynthResult {
  readonly cueId: string;
  readonly speaker: string;
  readonly language: StoryAudioLanguage;
  readonly voice: string;
  readonly engineUsed: 'edge-tts' | 'piper' | 'gtts' | 'fallback-synth' | 'silence';
  readonly wavPath: string;
}

export interface TranslateCuesOptions {
  readonly model?: string | null;
  readonly homeDir?: string;
  readonly pathEnv?: string;
  readonly offline?: boolean;
  readonly strict?: boolean;
  readonly timeoutMs?: number;
  readonly targetResolver?: typeof modelRouter.resolveChatTargets;
  readonly chatSender?: typeof modelRouter.sendChatMessage;
}

export interface TranslateCuesResult {
  readonly cues: StoryDialogueCue[];
  readonly translated: boolean;
  readonly modelUsed: string | null;
  readonly warning?: string;
}

export interface CueClipInput { readonly cue: StoryDialogueCue; readonly wavPath: string; }
export interface MasterMixOptions {
  readonly outDir: string;
  readonly outputFileName?: string;
  readonly totalDurationSeconds: number;
  readonly ambientWavPath?: string;
  readonly bgmWavPath?: string;
  readonly foleyWavPath?: string;
  readonly mp3PmSfxWavPath?: string;
  readonly ffmpegBin?: string;
  readonly pathEnv?: string;
  readonly ffmpegRunner?: (args: readonly string[]) => Promise<void>;
  readonly allowNoFfmpegFallback?: boolean;
  readonly sampleRate?: number;
  readonly channels?: number;
}

export interface MasterEpisodeAudioOptions {
  readonly audioLanguage?: StoryAudioLanguage;
  readonly soundLanguage?: string;
  readonly dubLanguage?: StoryDubLanguage;
  readonly translateTo?: string;
  readonly voiceMap?: Readonly<Record<string, string>>;
  readonly audioEngine?: StoryAudioEngine;
  readonly model?: string | null;
  readonly homeDir?: string;
  readonly pathEnv?: string;
  readonly offline?: boolean;
  readonly strict?: boolean;
  /** mp3.pm stem sourcing. On by default; set `false` to disable it explicitly. */
  readonly useMp3Pm?: boolean;
  readonly cacheDir?: string;
  readonly allowNoFfmpegFallback?: boolean;
  readonly edgeTtsBin?: string;
  readonly piperBin?: string;
  readonly piperModelPath?: string;
  readonly gttsBin?: string;
  readonly ffmpegBin?: string;
  readonly targetResolver?: typeof modelRouter.resolveChatTargets;
  readonly chatSender?: typeof modelRouter.sendChatMessage;
  readonly ffmpegRunner?: (args: readonly string[]) => Promise<void>;
  readonly onCueSynthesized?: (ev: { cueId: string; speaker: string; language: StoryAudioLanguage; engine: string; wavPath: string }) => void;
  readonly onDubReady?: (ev: { dubLanguage: StoryAudioLanguage; dubPath: string; warning?: string }) => void;
}

export interface MasterEpisodeAudioResult {
  readonly masterAudioPath: string;
  readonly mixPath: string;
  readonly dubAudioPath: string | null;
  readonly audioLanguage: StoryAudioLanguage;
  readonly dubLanguage: StoryDubLanguage;
  readonly subtitleLanguage?: StoryAudioLanguage;
  readonly spokenCues?: StoryDialogueCue[];
  readonly subtitleCues?: StoryDialogueCue[];
  readonly mp3PmSources?: readonly Mp3PmFetchedAudio[];
  /** Audit sidecar recording the licence state and attribution of every mp3.pm stem. */
  readonly mp3PmAttributionPath?: string;
  readonly engineUsed: string;
  readonly cuesSynthesized: number;
  readonly cueAudioPaths: string[];
  readonly translationWarning?: string;
  readonly stageStatus: Record<string, string>;
}

export function normalizeAudioLanguage(raw: unknown, fallback: StoryAudioLanguage = 'en'): StoryAudioLanguage {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return clean === 'ja' || clean === 'en' || clean === 'id' ? clean : fallback;
}

export function normalizeDubLanguage(raw: unknown, fallback: StoryDubLanguage = 'none'): StoryDubLanguage {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return clean === 'none' || clean === 'id' || clean === 'en' || clean === 'ja' ? clean : fallback;
}

export function normalizeAudioEngine(raw: unknown, fallback: StoryAudioEngine = 'edge-tts'): StoryAudioEngine {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return clean === 'piper' || clean === 'edge-tts' ? clean : fallback;
}

export function resolveCueVoice(
  cue: Pick<StoryDialogueCue, 'speaker' | 'speakerName'>,
  language: StoryAudioLanguage,
  engine: StoryAudioEngine,
  voiceMap?: Readonly<Record<string, string>>,
  speakerIndex = 0
): string {
  const mapped = (cue.speaker && voiceMap?.[cue.speaker]) || (cue.speakerName && voiceMap?.[cue.speakerName]);
  if (typeof mapped === 'string' && mapped.trim()) return mapped.trim();
  if (engine === 'piper') return DEFAULT_PIPER_VOICE_BY_LANGUAGE[language] || DEFAULT_PIPER_VOICE_BY_LANGUAGE.en;
  const pool = DEFAULT_VOICE_BY_LANGUAGE[language] || DEFAULT_VOICE_BY_LANGUAGE.en;
  return pool[Math.abs(speakerIndex) % pool.length];
}

export async function translateCues(
  cues: readonly StoryDialogueCue[],
  sourceLang: StoryAudioLanguage,
  targetLang: StoryDubLanguage,
  options: TranslateCuesOptions = {}
): Promise<TranslateCuesResult> {
  const src = normalizeAudioLanguage(sourceLang, 'en');
  const tgt = normalizeDubLanguage(targetLang, 'none');
  const copied = (cues || []).map((c) => ({ ...c }));
  if (copied.length === 0 || tgt === 'none' || tgt === src) {
    return { cues: copied, translated: false, modelUsed: null };
  }

  const hasInjectedLlm = Boolean(options.targetResolver || options.chatSender);
  const offline = options.offline === true || process.env.KONOHA_OFFLINE === '1';
  if (offline && !hasInjectedLlm) {
    const msg = `Cannot translate cues from ${src} to ${tgt} while offline`;
    if (options.strict) throw new Error(msg);
    return { cues: copied, translated: false, modelUsed: null, warning: msg };
  }

  const resolveTargets = options.targetResolver || modelRouter.resolveChatTargets;
  const sendChat = options.chatSender || modelRouter.sendChatMessage;
  const targets = resolveTargets({
    model: options.model ?? null,
    ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    ...(options.pathEnv !== undefined ? { pathEnv: options.pathEnv } : {})
  });
  if (!targets || targets.length === 0) {
    const msg = `No LLM chat target configured to translate cues from ${src} to ${tgt}`;
    if (options.strict) throw new Error(msg);
    return { cues: copied, translated: false, modelUsed: null, warning: msg };
  }

  const payload = copied.map((c) => ({
    id: c.id,
    text: String(c.text || c.subtitle || c.speakerName || c.speaker || '').trim()
  }));
  const tgtLabel = LANGUAGE_DISPLAY_NAMES[tgt] || tgt;
  const srcLabel = LANGUAGE_DISPLAY_NAMES[src] || src;
  const system = `You are a professional anime dialogue translator. Translate every line naturally from ${srcLabel} into ${tgtLabel}. Return ONLY valid JSON of the form {"translations":{"<id>":"<translated line>"}} preserving all ids.`;
  const userText = `Translate these dialogue cues into ${tgtLabel}:\n${JSON.stringify(payload)}`;

  let lastError = 'Translation returned invalid JSON';
  const failover = modelRouter.createTargetFailoverState();
  for (const target of targets) {
    if (modelRouter.shouldSkipTarget(target, failover)) continue;
    try {
      const res = await sendChat(target, {
        system,
        userText,
        model: target.model || options.model || undefined,
        temperature: 0.2,
        max_tokens: Math.min(12288, Math.max(4096, copied.length * 240)),
        timeoutMs: options.timeoutMs || Math.max(25000, copied.length * 1400),
        stream: false
      });
      const raw = String(res.text || res.content || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
      const match = raw.match(/\{[\s\S]*\}/);
      if (match) {
        const parsed = JSON.parse(match[0]) as { translations?: Record<string, unknown> };
        const map = parsed?.translations;
        if (map && typeof map === 'object') {
          const translatedCues = copied.map((c) => {
            const line = typeof map[c.id] === 'string' && String(map[c.id]).trim()
              ? String(map[c.id]).trim()
              : (c.text || c.subtitle || '');
            return { ...c, text: line, subtitle: line };
          });
          return {
            cues: translatedCues,
            translated: true,
            modelUsed: String(res.model_used || target.model || 'llm')
          };
        }
      }
      lastError = 'Translation response missing translations map';
    } catch (err) {
      modelRouter.recordTargetFailure(target, err, failover);
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  if (options.strict) {
    throw new Error(`Cue translation failed (${src} -> ${tgt}): ${lastError}`);
  }
  return { cues: copied, translated: false, modelUsed: null, warning: lastError };
}

// runExternalTtsAttempt imported from audio_mix_utils

export async function synthesizeCueAudio(
  cue: StoryDialogueCue,
  options: CueAudioSynthOptions
): Promise<CueAudioSynthResult> {
  const language = normalizeAudioLanguage(options.language, 'en');
  const engine = normalizeAudioEngine(options.engine, 'edge-tts');
  const voice = options.voice || resolveCueVoice(cue, language, engine, options.voiceMap, options.speakerIndex || 0);
  const text = String(cue.text || cue.subtitle || cue.speakerName || cue.speaker || '').trim();
  const safeId = String(cue.id || 'cue').replace(/[^a-zA-Z0-9_-]/g, '_');
  const outWavPath = path.join(options.outDir, options.fileName || `${safeId}_${language}.wav`);
  fs.mkdirSync(options.outDir, { recursive: true });

  const durSec = Math.max(0.4, (Number(cue.end) || 1) - (Number(cue.start) || 0));
  if (!text) {
    fs.writeFileSync(outWavPath, renderFallbackVoiceWav(durSec, 0, true));
    return { cueId: cue.id, speaker: cue.speaker, language, voice: 'silence', engineUsed: 'silence', wavPath: outWavPath };
  }

  const ffmpegBin = resolveBinary(['ffmpeg'], options.ffmpegBin, options.pathEnv);
  const edgeBin = resolveBinary(['edge-tts'], options.edgeTtsBin || process.env.KONOHA_EDGE_TTS_BIN, options.pathEnv);
  const piperBin = resolveBinary(['piper'], options.piperBin || process.env.KONOHA_PIPER_BIN, options.pathEnv);
  const offline = options.offline === true || process.env.KONOHA_OFFLINE === '1';
  const errors: string[] = [];

  if (engine === 'edge-tts' && !offline && !options.skipEdgeTts && edgeBin) {
    const rawOut = path.join(options.outDir, `.raw_${safeId}_${language}.mp3`);
    try {
      await runExternalTtsAttempt(
        edgeBin,
        ['--text', text, '--voice', voice, '--write-media', rawOut],
        rawOut,
        outWavPath,
        ffmpegBin,
        { pathEnv: options.pathEnv, timeoutMs: options.timeoutMs || 6000 }
      );
      return { cueId: cue.id, speaker: cue.speaker, language, voice, engineUsed: 'edge-tts', wavPath: outWavPath };
    } catch (err) {
      errors.push(`edge-tts: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (engine === 'edge-tts' && !offline && !options.skipEdgeTts && !edgeBin) {
    errors.push('edge-tts: binary not found');
  }

  if (!options.skipPiper && piperBin) {
    const rawOut = path.join(options.outDir, `.piper_${safeId}_${language}.wav`);
    try {
      const piperModel = resolvePiperModel(voice, options.piperModelPath);
      const piperArgs = [...(piperModel ? ['-m', piperModel] : []), '-f', rawOut];
      await runExternalTtsAttempt(piperBin, piperArgs, rawOut, outWavPath, ffmpegBin, {
        stdinText: `${text}\n`,
        pathEnv: options.pathEnv,
        timeoutMs: options.timeoutMs || 8000
      });
      return { cueId: cue.id, speaker: cue.speaker, language, voice, engineUsed: 'piper', wavPath: outWavPath };
    } catch (err) {
      errors.push(`piper: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else if (!options.skipPiper) {
    errors.push('piper: binary not found');
  }

  const gttsBin = resolveBinary(['gtts-cli'], options.gttsBin || process.env.KONOHA_GTTS_BIN, options.pathEnv);
  const allowGtts = !offline && Boolean(gttsBin) && (options.gttsBin !== undefined || !(options.strict && options.edgeTtsBin && options.piperBin));
  if (allowGtts && gttsBin) {
    const rawOut = path.join(options.outDir, `.gtts_${safeId}_${language}.mp3`);
    try {
      const pitchRatio = resolveSpeakerPitchRatio(cue, options.speakerIndex || 0, options.pitchShift);
      await runExternalTtsAttempt(gttsBin, [text, '-l', language, '--output', rawOut], rawOut, outWavPath, ffmpegBin, { pathEnv: options.pathEnv, timeoutMs: options.timeoutMs || 10000 }, pitchRatio);
      return { cueId: cue.id, speaker: cue.speaker, language, voice: `gtts-${language}`, engineUsed: 'gtts', wavPath: outWavPath };
    } catch (err) {
      errors.push(`gtts: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (options.strict) {
    throw new Error(`TTS synthesis failed for cue '${cue.id}': ${errors.join('; ')}`);
  }
  fs.writeFileSync(outWavPath, renderFallbackVoiceWav(durSec, options.speakerIndex || 0, false));
  return { cueId: cue.id, speaker: cue.speaker, language, voice, engineUsed: 'fallback-synth', wavPath: outWavPath };
}

export function buildMasterMixFfmpegArgs(opts: {
  bedPath: string;
  cueClips: readonly CueClipInput[];
  bgmWavPath?: string;
  foleyWavPath?: string;
  mp3PmSfxWavPath?: string;
  outputPath: string;
  sampleRate?: number;
  channels?: number;
}): string[] {
  const sampleRate = opts.sampleRate || SAMPLE_RATE;
  const channels = opts.channels || CHANNELS;
  const layout = channels === 1 ? 'mono' : 'stereo';
  const format = `aformat=sample_fmts=fltp:sample_rates=${sampleRate}:channel_layouts=${layout}`;
  const args: string[] = ['-y', '-loglevel', 'error', '-i', opts.bedPath];
  const filterParts: string[] = [`[0:a]${format}[bed]`];
  const voiceLabels: string[] = ['[bed]'];

  opts.cueClips.forEach((clip, idx) => {
    args.push('-i', clip.wavPath);
    const delayMs = Math.max(0, Math.round((Number(clip.cue.start) || 0) * 1000));
    filterParts.push(`[${idx + 1}:a]${format},volume=1.35,adelay=${delayMs}|${delayMs}[c${idx}]`);
    voiceLabels.push(`[c${idx}]`);
  });

  const finalInputs: string[] = [];
  if (opts.cueClips.length > 0) {
    filterParts.push(`${voiceLabels.join('')}amix=inputs=${voiceLabels.length}:duration=first:normalize=0,asplit=2[voices_mix][voices_sc]`);
    finalInputs.push('[voices_mix]');
  } else {
    finalInputs.push('[bed]');
  }

  let nextIdx = 1 + opts.cueClips.length;
  if (opts.foleyWavPath && fs.existsSync(opts.foleyWavPath)) {
    args.push('-stream_loop', '-1', '-i', opts.foleyWavPath);
    filterParts.push(`[${nextIdx}:a]${format},volume=0.72[foley]`);
    finalInputs.push('[foley]');
    nextIdx += 1;
  }
  if (opts.mp3PmSfxWavPath && fs.existsSync(opts.mp3PmSfxWavPath)) {
    args.push('-stream_loop', '-1', '-i', opts.mp3PmSfxWavPath);
    filterParts.push(`[${nextIdx}:a]${format},volume=0.25[mp3sfx]`);
    finalInputs.push('[mp3sfx]');
    nextIdx += 1;
  }
  if (opts.bgmWavPath && fs.existsSync(opts.bgmWavPath)) {
    args.push('-stream_loop', '-1', '-i', opts.bgmWavPath);
    filterParts.push(`[${nextIdx}:a]${format},volume=0.38[bgm_raw]`);
    if (opts.cueClips.length > 0) {
      filterParts.push('[bgm_raw][voices_sc]sidechaincompress=threshold=0.018:ratio=5:attack=25:release=320[bgm_duck]');
      finalInputs.push('[bgm_duck]');
    } else {
      finalInputs.push('[bgm_raw]');
    }
  }

  filterParts.push(`${finalInputs.join('')}amix=inputs=${finalInputs.length}:duration=first:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11[mix]`);
  args.push('-filter_complex', filterParts.join(';'), '-map', '[mix]', '-ar', String(sampleRate), '-ac', String(channels), '-c:a', 'pcm_s16le', opts.outputPath);
  return args;
}

export async function buildMasterMix(
  cueClips: readonly CueClipInput[],
  options: MasterMixOptions
): Promise<string> {
  fs.mkdirSync(options.outDir, { recursive: true });
  const outputPath = path.join(options.outDir, options.outputFileName || 'mix.wav');
  const tmpOut = path.join(options.outDir, `.tmp-${process.pid}-${Date.now()}-${path.basename(outputPath)}`);
  const bedPath = options.ambientWavPath && fs.existsSync(options.ambientWavPath)
    ? options.ambientWavPath
    : path.join(options.outDir, `.bed_${path.basename(outputPath)}`);
  const createdBed = !options.ambientWavPath || !fs.existsSync(options.ambientWavPath);
  if (createdBed) fs.writeFileSync(bedPath, renderFallbackVoiceWav(Math.max(0.5, options.totalDurationSeconds), 0, true));

  try {
    const ffmpegBin = options.ffmpegRunner ? 'ffmpeg' : resolveBinary(['ffmpeg'], options.ffmpegBin, options.pathEnv);
    if (!ffmpegBin && !options.ffmpegRunner) {
      if (options.allowNoFfmpegFallback) {
        const fallbackSource = cueClips.find((c) => isRiffWave(c.wavPath))?.wavPath || bedPath;
        fs.copyFileSync(fallbackSource, outputPath);
        return outputPath;
      }
      throw new Error('ffmpeg binary not found for buildMasterMix');
    }
    const args = buildMasterMixFfmpegArgs({
      bedPath,
      cueClips,
      bgmWavPath: options.bgmWavPath,
      foleyWavPath: options.foleyWavPath,
      mp3PmSfxWavPath: options.mp3PmSfxWavPath,
      outputPath: tmpOut,
      sampleRate: options.sampleRate,
      channels: options.channels
    });
    if (options.ffmpegRunner) {
      await options.ffmpegRunner(args);
    } else {
      const mixTimeoutMs = Math.max(25000, Math.round((options.totalDurationSeconds || 30) * 600 + cueClips.length * 500));
      await spawnCli(ffmpegBin!, args, { pathEnv: options.pathEnv, timeoutMs: mixTimeoutMs });
    }
    if (!isRiffWave(tmpOut)) {
      throw new Error(`Master mix output missing or invalid RIFF/WAVE: ${tmpOut}`);
    }
    fs.renameSync(tmpOut, outputPath);
    return outputPath;
  } catch (err) {
    try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch { /* ignore */ }
    throw err;
  } finally {
    if (createdBed) {
      try { if (fs.existsSync(bedPath)) fs.unlinkSync(bedPath); } catch { /* ignore */ }
    }
  }
}

export async function masterEpisodeAudio(
  spec: AnimeStorySpec,
  outDir: string,
  options: MasterEpisodeAudioOptions = {}
): Promise<MasterEpisodeAudioResult> {
  const audioLanguage = normalizeAudioLanguage(options.audioLanguage ?? spec.audioLanguage ?? options.soundLanguage, 'en');
  const dubLanguage = normalizeDubLanguage(options.dubLanguage ?? spec.dubLanguage ?? options.translateTo, 'none');
  const audioEngine = normalizeAudioEngine(options.audioEngine ?? spec.audioEngine, 'edge-tts');
  const voiceMap: Record<string, string> = { ...spec.voiceMap, ...options.voiceMap };
  const cues = Array.isArray(spec.cues) ? spec.cues : [];
  const totalDurationSeconds = spec.fps > 0 && spec.totalFrames > 0 ? spec.totalFrames / spec.fps : 4;
  const clipsDir = path.join(outDir, 'audio_cues');
  fs.mkdirSync(clipsDir, { recursive: true });
  const speakerOrder = new Map<string, number>();
  const getSpeakerIndex = (speaker: string): number => {
    if (!speakerOrder.has(speaker)) speakerOrder.set(speaker, speakerOrder.size);
    return speakerOrder.get(speaker)!;
  };
  const enginesUsed = new Set<string>();
  const synthBase: Omit<CueAudioSynthOptions, 'language' | 'voice' | 'speakerIndex' | 'fileName' | 'pitchShift'> = {
    engine: audioEngine,
    voiceMap,
    outDir: clipsDir,
    offline: options.offline,
    strict: options.strict,
    edgeTtsBin: options.edgeTtsBin,
    piperBin: options.piperBin,
    piperModelPath: options.piperModelPath,
    gttsBin: options.gttsBin,
    ffmpegBin: options.ffmpegBin,
    pathEnv: options.pathEnv
  };
  const charPitchMap = new Map<string, number>();
  for (const ch of spec.characters || []) {
    if (ch?.id && typeof ch.pitchShift === 'number') charPitchMap.set(ch.id, ch.pitchShift);
  }

  let skipEdgeForEpisode = false;
  let skipPiperForEpisode = false;
  const synthesizeOne = async (cue: StoryDialogueCue, lang: StoryAudioLanguage, tag: string): Promise<CueClipInput> => {
    const idx = getSpeakerIndex(cue.speaker);
    const voice = resolveCueVoice(cue, lang, audioEngine, voiceMap, idx);
    const safeCueId = cue.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const res = await synthesizeCueAudio(cue, {
      ...synthBase,
      skipEdgeTts: skipEdgeForEpisode,
      skipPiper: skipPiperForEpisode,
      language: lang,
      voice,
      speakerIndex: idx,
      pitchShift: charPitchMap.get(cue.speaker),
      fileName: `${safeCueId}_${tag}.wav`
    });
    if (!options.edgeTtsBin && audioEngine === 'edge-tts' && res.engineUsed !== 'edge-tts' && res.engineUsed !== 'silence') {
      skipEdgeForEpisode = true;
    }
    if (!options.piperBin && (res.engineUsed === 'gtts' || res.engineUsed === 'fallback-synth')) {
      skipPiperForEpisode = true;
    }
    enginesUsed.add(res.engineUsed);
    options.onCueSynthesized?.({ cueId: res.cueId, speaker: res.speaker, language: res.language, engine: res.engineUsed, wavPath: res.wavPath });
    return { cue, wavPath: res.wavPath };
  };

  const synthesizeTrack = async (trackCues: readonly StoryDialogueCue[], lang: StoryAudioLanguage, tag: string): Promise<CueClipInput[]> => {
    if (trackCues.length === 0) return [];
    for (const cue of trackCues) getSpeakerIndex(cue.speaker);
    const out: CueClipInput[] = trackCues.map((cue) => ({ cue, wavPath: '' }));
    out[0] = await synthesizeOne(trackCues[0], lang, tag);
    let cursor = 1;
    const workers = Math.min(4, Math.max(0, trackCues.length - 1));
    await Promise.all(Array.from({ length: workers }, async () => {
      while (cursor < trackCues.length) {
        const i = cursor;
        cursor += 1;
        out[i] = await synthesizeOne(trackCues[i], lang, tag);
      }
    }));
    return out;
  };

  // Default ON (owner decision): only an explicit `useMp3Pm: false` disables mp3.pm.
  // Accepted risk: mp3.pm exposes no per-track licence feed. Each stem records
  // `licence: unverified:mp3.pm-terms` and its attribution in
  // `.mp3pm-attribution.json` next to the episode clips, and any stem failure still
  // soft-fails to the procedural bed rather than aborting the mix.
  const enableMp3Pm = options.useMp3Pm !== false && !options.offline && !options.ffmpegRunner && !options.edgeTtsBin;
  const bedStemsPromise = prepareEpisodeSoundBedStems({
    spec,
    clipsDir,
    totalDurationSeconds,
    useMp3Pm: enableMp3Pm,
    cacheDir: options.cacheDir,
    offline: options.offline,
    ffmpegBin: options.ffmpegBin
  });
  // Attach rejection handler immediately in case cue translation throws in strict mode
  bedStemsPromise.catch(() => { /* re-thrown on await */ });

  let spokenCues = cues.map((c) => ({ ...c }));
  let translationWarning: string | undefined;
  let bedStems: Awaited<ReturnType<typeof prepareEpisodeSoundBedStems>> | null = null;

  try {
    if (spokenCues.length > 0 && needsCueLocalization(spokenCues, audioLanguage)) {
      const loc = await translateCues(spokenCues, audioLanguage === 'en' ? 'ja' : 'en', audioLanguage, {
        model: options.model,
        homeDir: options.homeDir,
        pathEnv: options.pathEnv,
        offline: options.offline,
        strict: options.strict,
        targetResolver: options.targetResolver,
        chatSender: options.chatSender
      });
      if (loc.translated) {
        spokenCues = loc.cues;
      } else if (!options.strict) {
        spokenCues = localizeFallbackCues(spokenCues, audioLanguage, spec);
        if (loc.warning) translationWarning = loc.warning;
      }
    }

    const primaryClips = await synthesizeTrack(spokenCues, audioLanguage, audioLanguage);
    bedStems = await bedStemsPromise;
    const mixOpts: MasterMixOptions = {
      outDir,
      totalDurationSeconds,
      bgmWavPath: bedStems.bgmWavPath,
      foleyWavPath: bedStems.foleyWavPath,
      ...(bedStems.mp3PmSfxWavPath ? { mp3PmSfxWavPath: bedStems.mp3PmSfxWavPath } : {}),
      ffmpegBin: options.ffmpegBin,
      pathEnv: options.pathEnv,
      ffmpegRunner: options.ffmpegRunner,
      allowNoFfmpegFallback: options.allowNoFfmpegFallback
    };
    const mixPath = await buildMasterMix(primaryClips, { ...mixOpts, outputFileName: 'mix.wav' });

    let dubAudioPath: string | null = null;
    let subtitleCues = spokenCues.map((c) => ({ ...c }));
    let subtitleLanguage: StoryAudioLanguage = audioLanguage;
    if (dubLanguage !== 'none' && dubLanguage !== audioLanguage) {
      const trSource = needsCueLocalization(cues, audioLanguage) ? cues : spokenCues;
      const trSourceLang: StoryAudioLanguage = trSource === cues && needsCueLocalization(cues, audioLanguage) ? 'en' : audioLanguage;
      const tr = await translateCues(trSource, trSourceLang, dubLanguage, {
        model: options.model,
        homeDir: options.homeDir,
        pathEnv: options.pathEnv,
        offline: options.offline,
        strict: options.strict,
        targetResolver: options.targetResolver,
        chatSender: options.chatSender
      });
      translationWarning = tr.warning || translationWarning;
      const finalDubCues = tr.translated || options.strict ? tr.cues : localizeFallbackCues(tr.cues, dubLanguage, spec);
      subtitleCues = finalDubCues;
      subtitleLanguage = dubLanguage;
      const dubClips = await synthesizeTrack(finalDubCues, dubLanguage, `dub_${dubLanguage}`);
      dubAudioPath = await buildMasterMix(dubClips, { ...mixOpts, outputFileName: `dub_${dubLanguage}.wav` });
      options.onDubReady?.({ dubLanguage, dubPath: dubAudioPath, ...(translationWarning ? { warning: translationWarning } : {}) });
    }

    return {
      masterAudioPath: mixPath,
      mixPath,
      dubAudioPath,
      audioLanguage,
      dubLanguage,
      subtitleLanguage,
      spokenCues,
      subtitleCues,
      ...(bedStems.mp3PmSources.length > 0 ? { mp3PmSources: bedStems.mp3PmSources } : {}),
      ...(bedStems.mp3PmAttributionPath ? { mp3PmAttributionPath: bedStems.mp3PmAttributionPath } : {}),
      engineUsed: [...enginesUsed][0] || audioEngine,
      cuesSynthesized: primaryClips.length,
      cueAudioPaths: primaryClips.map((c) => c.wavPath),
      ...(translationWarning ? { translationWarning } : {}),
      stageStatus: { sai_audio_master: 'completed' }
    };
  } finally {
    const resolvedBed = bedStems || await bedStemsPromise.catch(() => null);
    for (const tmp of resolvedBed?.tempFiles || []) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* cleanup */ }
    }
  }
}
