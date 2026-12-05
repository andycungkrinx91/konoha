/**
 * Real multi-speaker TTS synthesis, LLM dialogue translation, and FFmpeg
 * timed audio mastering for Yamanaka (`sai_audio_master`).
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import * as modelRouter from '../../../mcp/three_asset/model_router';
import { toWav } from '../arena_combat/audio';
import type { StoryAudioEngine, StoryAudioLanguage, StoryDialogueCue, StoryDubLanguage, AnimeStorySpec } from './story_schema';

const SAMPLE_RATE = 44100;
const CHANNELS = 2;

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
  readonly ffmpegBin?: string;
  readonly pathEnv?: string;
  readonly timeoutMs?: number;
}

export interface CueAudioSynthResult {
  readonly cueId: string;
  readonly speaker: string;
  readonly language: StoryAudioLanguage;
  readonly voice: string;
  readonly engineUsed: 'edge-tts' | 'piper' | 'fallback-synth' | 'silence';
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
  readonly allowNoFfmpegFallback?: boolean;
  readonly edgeTtsBin?: string;
  readonly piperBin?: string;
  readonly piperModelPath?: string;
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

function isExecutableFile(candidate: string, isWindows: boolean): boolean {
  try {
    const st = fs.statSync(candidate);
    return st.isFile() && (isWindows || (st.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

function resolveBinary(names: readonly string[], explicitPath?: string, pathEnv?: string): string | null {
  const isWindows = process.platform === 'win32';
  if (explicitPath && explicitPath.trim()) {
    const cleaned = path.resolve(explicitPath.trim());
    return fs.existsSync(cleaned) ? cleaned : null;
  }
  const home = os.homedir();
  const basePath = pathEnv !== undefined
    ? pathEnv
    : [process.env.PATH || '', path.join(home, '.local', 'bin')].filter(Boolean).join(path.delimiter);
  const exts = isWindows ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const dir of basePath.split(path.delimiter)) {
    if (!dir) continue;
    for (const binName of names) {
      for (const ext of exts) {
        const cand = path.join(dir, binName.endsWith(ext) ? binName : `${binName}${ext}`);
        if (isExecutableFile(cand, isWindows)) return cand;
      }
    }
  }
  return null;
}

function spawnCli(
  command: string,
  args: readonly string[],
  opts: { stdinText?: string; timeoutMs?: number; pathEnv?: string } = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
    const quote = (v: string): string => `"${v.replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;
    const spawnCmd = isWinCmd ? (process.env.ComSpec || 'cmd.exe') : command;
    const spawnArgs = isWinCmd
      ? ['/d', '/s', '/c', `"${[command, ...args].map(quote).join(' ')}"`]
      : [...args];
    const env: NodeJS.ProcessEnv = opts.pathEnv !== undefined
      ? { ...process.env, PATH: opts.pathEnv }
      : { ...process.env };

    const proc = spawn(spawnCmd, spawnArgs, {
      env,
      shell: false,
      windowsHide: true,
      ...(isWinCmd ? { windowsVerbatimArguments: true } : {}),
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let settled = false;
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const timeoutMs = opts.timeoutMs || 15000;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill('SIGKILL'); } catch { /* exited */ }
      reject(new Error(`Command ${path.basename(command)} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    proc.stdout?.on('data', (c: Buffer) => outChunks.push(c));
    proc.stderr?.on('data', (c: Buffer) => errChunks.push(c));
    proc.stdin?.on('error', () => { /* ignore EPIPE if child closes early */ });
    proc.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    proc.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(outChunks).toString('utf8');
      const stderr = Buffer.concat(errChunks).toString('utf8');
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${path.basename(command)} exited with code ${code}: ${(stderr || stdout).trim().slice(0, 240)}`));
      }
    });
    if (opts.stdinText !== undefined && proc.stdin && !proc.stdin.destroyed) {
      proc.stdin.write(opts.stdinText);
    }
    try { proc.stdin?.end(); } catch { /* ignore */ }
  });
}

function isRiffWave(filePath: string): boolean {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 44) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const head = Buffer.alloc(12);
    fs.readSync(fd, head, 0, 12, 0);
    return head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WAVE';
  } finally {
    fs.closeSync(fd);
  }
}

function resolvePiperModel(voice: string, explicitPath?: string): string | null {
  if (explicitPath && explicitPath.trim() && fs.existsSync(explicitPath.trim())) {
    return path.resolve(explicitPath.trim());
  }
  const envModel = (process.env.KONOHA_PIPER_MODEL || '').trim();
  if (envModel && fs.existsSync(envModel)) return path.resolve(envModel);
  const home = os.homedir();
  for (const dir of [
    process.env.KONOHA_PIPER_MODELS_DIR || '',
    path.join(home, '.konoha', 'piper'),
    path.join(home, '.local', 'share', 'piper')
  ]) {
    if (!dir) continue;
    const candidate = path.join(dir, voice.endsWith('.onnx') ? voice : `${voice}.onnx`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function renderFallbackVoiceWav(durationSec: number, speakerIndex: number, silent = false): Buffer {
  const safeDuration = Math.max(0.25, durationSec);
  const frames = Math.max(1, Math.round(safeDuration * SAMPLE_RATE));
  const stereo = new Float32Array(frames * CHANNELS);
  if (!silent) {
    const baseHz = 185 + (Math.abs(speakerIndex) % 5) * 42;
    for (let i = 0; i < frames; i += 1) {
      const t = i / SAMPLE_RATE;
      const env = Math.sin(Math.min(1, t / safeDuration) * Math.PI) * 0.22;
      const cadence = 0.65 + 0.35 * Math.sin(Math.PI * 2 * 4.5 * t);
      const val = (Math.sin(Math.PI * 2 * baseHz * t) + 0.35 * Math.sin(Math.PI * 2 * baseHz * 2 * t)) * env * cadence;
      stereo[i * 2] = val;
      stereo[i * 2 + 1] = val;
    }
  }
  return toWav(stereo);
}

async function normalizeClipToWav(
  inputPath: string,
  outWavPath: string,
  ffmpegBin: string | null,
  pathEnv?: string
): Promise<void> {
  if (ffmpegBin && fs.existsSync(inputPath)) {
    const tmpWav = `${outWavPath}.tmp.${process.pid}.wav`;
    try {
      await spawnCli(
        ffmpegBin,
        ['-y', '-loglevel', 'error', '-i', inputPath, '-ar', String(SAMPLE_RATE), '-ac', String(CHANNELS), '-c:a', 'pcm_s16le', tmpWav],
        { pathEnv, timeoutMs: 15000 }
      );
      if (isRiffWave(tmpWav)) {
        fs.renameSync(tmpWav, outWavPath);
        return;
      }
    } finally {
      try { if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav); } catch { /* cleanup best-effort */ }
    }
  }
  if (isRiffWave(inputPath)) {
    if (path.resolve(inputPath) !== path.resolve(outWavPath)) {
      fs.copyFileSync(inputPath, outWavPath);
    }
    return;
  }
  throw new Error(`TTS audio output is neither WAV nor convertible via ffmpeg: ${inputPath}`);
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
        max_tokens: Math.min(8192, Math.max(2048, copied.length * 160)),
        timeoutMs: options.timeoutMs || Math.max(25000, copied.length * 1200),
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

async function runExternalTtsAttempt(
  binPath: string,
  args: readonly string[],
  rawOutPath: string,
  outWavPath: string,
  ffmpegBin: string | null,
  opts: { stdinText?: string; pathEnv?: string; timeoutMs?: number }
): Promise<boolean> {
  try {
    await spawnCli(binPath, args, opts);
    await normalizeClipToWav(rawOutPath, outWavPath, ffmpegBin, opts.pathEnv);
    return true;
  } finally {
    try { if (fs.existsSync(rawOutPath)) fs.unlinkSync(rawOutPath); } catch { /* ignore */ }
  }
}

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

  if (engine === 'edge-tts' && !offline && edgeBin) {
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
  } else if (engine === 'edge-tts' && !offline && !edgeBin) {
    errors.push('edge-tts: binary not found');
  }

  if (piperBin) {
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
  } else {
    errors.push('piper: binary not found');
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
  const mixInputs: string[] = ['[bed]'];

  opts.cueClips.forEach((clip, idx) => {
    args.push('-i', clip.wavPath);
    const delayMs = Math.max(0, Math.round((Number(clip.cue.start) || 0) * 1000));
    filterParts.push(`[${idx + 1}:a]${format},adelay=${delayMs}|${delayMs}[c${idx}]`);
    mixInputs.push(`[c${idx}]`);
  });

  filterParts.push(
    `${mixInputs.join('')}amix=inputs=${mixInputs.length}:duration=first:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11[mix]`
  );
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
  if (createdBed) {
    fs.writeFileSync(bedPath, renderFallbackVoiceWav(Math.max(0.5, options.totalDurationSeconds), 0, true));
  }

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
  const synthBase: Omit<CueAudioSynthOptions, 'language' | 'voice' | 'speakerIndex' | 'fileName'> = {
    engine: audioEngine,
    voiceMap,
    outDir: clipsDir,
    offline: options.offline,
    strict: options.strict,
    edgeTtsBin: options.edgeTtsBin,
    piperBin: options.piperBin,
    piperModelPath: options.piperModelPath,
    ffmpegBin: options.ffmpegBin,
    pathEnv: options.pathEnv
  };

  const synthesizeTrack = async (trackCues: readonly StoryDialogueCue[], lang: StoryAudioLanguage, tag: string): Promise<CueClipInput[]> => {
    const out: CueClipInput[] = [];
    for (const cue of trackCues) {
      const idx = getSpeakerIndex(cue.speaker);
      const voice = resolveCueVoice(cue, lang, audioEngine, voiceMap, idx);
      const safeCueId = cue.id.replace(/[^a-zA-Z0-9_-]/g, '_');
      const res = await synthesizeCueAudio(cue, { ...synthBase, language: lang, voice, speakerIndex: idx, fileName: `${safeCueId}_${tag}.wav` });
      enginesUsed.add(res.engineUsed);
      out.push({ cue, wavPath: res.wavPath });
      options.onCueSynthesized?.({ cueId: res.cueId, speaker: res.speaker, language: res.language, engine: res.engineUsed, wavPath: res.wavPath });
    }
    return out;
  };

  const primaryClips = await synthesizeTrack(cues, audioLanguage, audioLanguage);
  const mixOpts = {
    outDir,
    totalDurationSeconds,
    ffmpegBin: options.ffmpegBin,
    pathEnv: options.pathEnv,
    ffmpegRunner: options.ffmpegRunner,
    allowNoFfmpegFallback: options.allowNoFfmpegFallback
  };
  const mixPath = await buildMasterMix(primaryClips, { ...mixOpts, outputFileName: 'mix.wav' });

  let dubAudioPath: string | null = null;
  let translationWarning: string | undefined;
  if (dubLanguage !== 'none' && dubLanguage !== audioLanguage) {
    const tr = await translateCues(cues, audioLanguage, dubLanguage, {
      model: options.model,
      homeDir: options.homeDir,
      pathEnv: options.pathEnv,
      offline: options.offline,
      strict: options.strict,
      targetResolver: options.targetResolver,
      chatSender: options.chatSender
    });
    translationWarning = tr.warning;
    const dubClips = await synthesizeTrack(tr.cues, dubLanguage, `dub_${dubLanguage}`);
    dubAudioPath = await buildMasterMix(dubClips, { ...mixOpts, outputFileName: `dub_${dubLanguage}.wav` });
    options.onDubReady?.({ dubLanguage, dubPath: dubAudioPath, ...(translationWarning ? { warning: translationWarning } : {}) });
  }

  return {
    masterAudioPath: mixPath,
    mixPath,
    dubAudioPath,
    audioLanguage,
    dubLanguage,
    engineUsed: [...enginesUsed][0] || audioEngine,
    cuesSynthesized: primaryClips.length,
    cueAudioPaths: primaryClips.map((c) => c.wavPath),
    ...(translationWarning ? { translationWarning } : {}),
    stageStatus: { sai_audio_master: 'completed' },
  };
}
