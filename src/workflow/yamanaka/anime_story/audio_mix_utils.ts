/**
 * FFmpeg subprocess utilities, binary discovery, WAV validation, and clip
 * normalization helpers for Yamanaka episode audio mastering.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { toWav } from '../arena_combat/audio';

export const AUDIO_SAMPLE_RATE = 44100;
export const AUDIO_CHANNELS = 2;

export function isExecutableFile(candidate: string, isWindows: boolean): boolean {
  try {
    const st = fs.statSync(candidate);
    return st.isFile() && (isWindows || (st.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

export function resolveBinary(names: readonly string[], explicitPath?: string, pathEnv?: string): string | null {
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

export function spawnCli(
  command: string,
  args: readonly string[],
  opts: { stdinText?: string; timeoutMs?: number; pathEnv?: string } = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const isWinCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
    const quote = (v: string): string => `"${v.replace(/[\r\n]+/g, ' ').replace(/"/g, '""')}"`;
    const spawnCmd = isWinCmd ? (process.env.ComSpec || 'cmd.exe') : command;
    const spawnArgs = isWinCmd ? ['/d', '/s', '/c', `"${[command, ...args].map(quote).join(' ')}"`] : [...args];
    const env: NodeJS.ProcessEnv = opts.pathEnv !== undefined ? { ...process.env, PATH: opts.pathEnv } : { ...process.env };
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
    proc.stdin?.on('error', () => { /* ignore EPIPE */ });
    proc.once('error', (err) => { if (!settled) { settled = true; clearTimeout(timer); reject(err); } });
    proc.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(outChunks).toString('utf8');
      const stderr = Buffer.concat(errChunks).toString('utf8');
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${path.basename(command)} exited with code ${code}: ${(stderr || stdout).trim().slice(0, 240)}`));
    });
    if (opts.stdinText !== undefined && proc.stdin && !proc.stdin.destroyed) proc.stdin.write(opts.stdinText);
    try { proc.stdin?.end(); } catch { /* ignore */ }
  });
}

export function isRiffWave(filePath: string): boolean {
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

export function resolvePiperModel(voice: string, explicitPath?: string): string | null {
  if (explicitPath && explicitPath.trim() && fs.existsSync(explicitPath.trim())) return path.resolve(explicitPath.trim());
  const envModel = (process.env.KONOHA_PIPER_MODEL || '').trim();
  if (envModel && fs.existsSync(envModel)) return path.resolve(envModel);
  const home = os.homedir();
  for (const dir of [
    process.env.KONOHA_PIPER_MODELS_DIR || '',
    path.join(home, '.konoha', 'piper'),
    path.join(home, '.konoha', 'models', 'tts', 'piper'),
    path.join(home, '.local', 'share', 'piper')
  ]) {
    if (!dir) continue;
    const candidate = path.join(dir, voice.endsWith('.onnx') ? voice : `${voice}.onnx`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function renderFallbackVoiceWav(durationSec: number, speakerIndex: number, silent = false): Buffer {
  const safeDuration = Math.max(0.25, durationSec);
  const frames = Math.max(1, Math.round(safeDuration * AUDIO_SAMPLE_RATE));
  const stereo = new Float32Array(frames * AUDIO_CHANNELS);
  if (!silent) {
    const baseHz = 185 + (Math.abs(speakerIndex) % 5) * 42;
    for (let i = 0; i < frames; i += 1) {
      const t = i / AUDIO_SAMPLE_RATE;
      const env = Math.sin(Math.min(1, t / safeDuration) * Math.PI) * 0.22;
      const cadence = 0.65 + 0.35 * Math.sin(Math.PI * 2 * 4.5 * t);
      const val = (Math.sin(Math.PI * 2 * baseHz * t) + 0.35 * Math.sin(Math.PI * 2 * baseHz * 2 * t)) * env * cadence;
      stereo[i * 2] = val;
      stereo[i * 2 + 1] = val;
    }
  }
  return toWav(stereo);
}

export async function normalizeClipToWav(
  inputPath: string,
  outWavPath: string,
  ffmpegBin: string | null,
  pathEnv?: string,
  pitchRatio = 1
): Promise<void> {
  if (ffmpegBin && fs.existsSync(inputPath)) {
    const tmpWav = `${outWavPath}.tmp.${process.pid}.wav`;
    const afFilter = pitchRatio !== 1 && Math.abs(pitchRatio - 1) > 0.02
      ? ['-af', `asetrate=${Math.round(AUDIO_SAMPLE_RATE * pitchRatio)},aresample=${AUDIO_SAMPLE_RATE},atempo=${(1 / pitchRatio).toFixed(3)}`]
      : [];
    try {
      await spawnCli(
        ffmpegBin,
        ['-y', '-loglevel', 'error', '-i', inputPath, ...afFilter, '-ar', String(AUDIO_SAMPLE_RATE), '-ac', String(AUDIO_CHANNELS), '-c:a', 'pcm_s16le', tmpWav],
        { pathEnv, timeoutMs: 15000 }
      );
      if (isRiffWave(tmpWav)) { fs.renameSync(tmpWav, outWavPath); return; }
    } finally { try { if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav); } catch { /* best-effort */ } }
  }
  if (isRiffWave(inputPath)) {
    if (path.resolve(inputPath) !== path.resolve(outWavPath)) fs.copyFileSync(inputPath, outWavPath);
    return;
  }
  throw new Error(`TTS audio output is neither WAV nor convertible via ffmpeg: ${inputPath}`);
}

export async function runExternalTtsAttempt(
  binPath: string,
  args: readonly string[],
  rawOutPath: string,
  outWavPath: string,
  ffmpegBin: string | null,
  opts: { stdinText?: string; pathEnv?: string; timeoutMs?: number },
  pitchRatio = 1
): Promise<boolean> {
  try {
    await spawnCli(binPath, args, opts);
    await normalizeClipToWav(rawOutPath, outWavPath, ffmpegBin, opts.pathEnv, pitchRatio);
    return true;
  } finally {
    try { if (fs.existsSync(rawOutPath)) fs.unlinkSync(rawOutPath); } catch { /* ignore */ }
  }
}
