/**
 * Content-addressed local asset cache for Yamanaka Prompt-to-Anime visual backdrops
 * and normalized 44.1 kHz stereo PCM16 audio stems.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { KONOHA_DIR } from '../../runtime_state';
import { swallow } from '../../swallowed_error';

const DEFAULT_FETCH_TIMEOUT_MS = 30000;
const AUDIO_SAMPLE_RATE = 44100;
const AUDIO_CHANNELS = 2;

const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'model/gltf-binary': '.glb',
  'model/gltf+json': '.gltf',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/ogg': '.ogg',
  'audio/flac': '.flac',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac'
};

export interface FetchResponseLike {
  ok: boolean;
  status?: number;
  statusText?: string;
  headers?: { get?: (name: string) => string | null };
  arrayBuffer: () => Promise<ArrayBuffer>;
}

export type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<FetchResponseLike>;

export interface AssetCacheOptions {
  cacheDir?: string;
  ext?: string;
  timeoutMs?: number;
  fetchFn?: FetchLike;
  ffmpegBin?: string;
  ffmpegRunner?: (args: readonly string[]) => Promise<void>;
}

export interface CachedVisualAsset {
  sha256: string;
  filePath: string;
  filename: string;
  loopbackUrl: string;
  bytes: number;
  cached: boolean;
}

export interface CachedAudioAsset {
  sha256: string;
  filePath: string;
  sampleRate: number;
  channels: number;
  codec: 'pcm_s16le';
  bytes: number;
  cached: boolean;
}

export function resolveAssetCacheRoot(cacheDir?: string): string {
  if (cacheDir && cacheDir.trim()) {
    return path.resolve(cacheDir);
  }
  return path.join(KONOHA_DIR, 'cache', 'yamanaka-assets');
}

export function resolveVisualCacheDir(cacheDir?: string): string {
  return path.join(resolveAssetCacheRoot(cacheDir), 'visual');
}

export function resolveAudioCacheDir(cacheDir?: string): string {
  return path.join(resolveAssetCacheRoot(cacheDir), 'audio');
}

function isHttpUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw);
}

function hasExplicitScheme(raw: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
}

function normalizeExtension(rawExt: string | undefined): string {
  if (!rawExt) return '';
  const clean = rawExt.trim().toLowerCase();
  const prefixed = clean.startsWith('.') ? clean : `.${clean}`;
  return /^\.[a-z0-9]{1,8}$/.test(prefixed) ? prefixed : '';
}

function sniffVisualExtension(buf: Buffer): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'glTF') return '.glb';
  const head = buf.subarray(0, 128).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return '.svg';
  return '';
}

function resolveExtensionFromSource(
  sourceUrlOrPath: string,
  contentType: string | null,
  payload: Buffer,
  overrideExt?: string,
  fallbackExt = '.bin'
): string {
  const fromOverride = normalizeExtension(overrideExt);
  if (fromOverride) return fromOverride;

  if (contentType) {
    const mime = contentType.split(';')[0].trim().toLowerCase();
    if (CONTENT_TYPE_EXTENSIONS[mime]) return CONTENT_TYPE_EXTENSIONS[mime];
  }

  let pathExt = '';
  try {
    const targetPath = isHttpUrl(sourceUrlOrPath) ? new URL(sourceUrlOrPath).pathname : sourceUrlOrPath;
    pathExt = normalizeExtension(path.extname(targetPath));
  } catch (err) {
    swallow(err, 'yamanaka_asset_cache#resolveExtensionFromSource');
  }
  if (pathExt) return pathExt;

  return sniffVisualExtension(payload) || fallbackExt;
}

async function loadSourceBytes(
  sourceUrlOrPath: string,
  options: AssetCacheOptions,
  kindLabel: string
): Promise<{ bytes: Buffer; contentType: string | null }> {
  if (typeof sourceUrlOrPath !== 'string' || !sourceUrlOrPath.trim()) {
    throw new Error(`${kindLabel} requires a non-empty URL or file path`);
  }
  const source = sourceUrlOrPath.trim();

  if (isHttpUrl(source)) {
    const fetchFn = options.fetchFn || (globalThis.fetch as FetchLike | undefined);
    if (typeof fetchFn !== 'function') {
      throw new Error(`${kindLabel} requires global fetch or options.fetchFn for HTTP(S) sources`);
    }
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_FETCH_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchFn(source, { signal: controller.signal });
      if (!response || !response.ok) {
        const status = response?.status ?? 'unknown';
        const reason = response?.statusText ? ` ${response.statusText}` : '';
        throw new Error(`Failed to fetch ${kindLabel} (${status}${reason}): ${source}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length === 0) {
        throw new Error(`Fetched ${kindLabel} payload is empty: ${source}`);
      }
      const contentType = response.headers?.get?.('content-type') ?? null;
      return { bytes, contentType };
    } finally {
      clearTimeout(timer);
    }
  }

  if (hasExplicitScheme(source)) {
    throw new Error(`Unsupported ${kindLabel} URL scheme: ${source}`);
  }

  const resolvedPath = path.resolve(source);
  if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isFile()) {
    throw new Error(`${kindLabel} file not found: ${resolvedPath}`);
  }
  const bytes = fs.readFileSync(resolvedPath);
  if (bytes.length === 0) {
    throw new Error(`${kindLabel} file is empty: ${resolvedPath}`);
  }
  return { bytes, contentType: null };
}

function writeAtomicFile(targetPath: string, payload: Buffer): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.tmp-${process.pid}-${Date.now()}-${path.basename(targetPath)}`);
  try {
    fs.writeFileSync(tmpPath, payload);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (unlinkErr) {
      swallow(unlinkErr, 'yamanaka_asset_cache#writeAtomicFileCleanup');
    }
    throw err;
  }
}

async function runFfmpegCommand(ffmpegBin: string, args: readonly string[]): Promise<void> {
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
      const detail = Buffer.concat(stderrChunks).toString('utf8').trim();
      reject(new Error(`ffmpeg audio normalization failed (exit ${code}): ${detail || 'unknown error'}`));
    });
  });
}

function isValidRiffWav(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size < 44) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(12);
    fs.readSync(fd, header, 0, 12, 0);
    return header.subarray(0, 4).toString('ascii') === 'RIFF'
      && header.subarray(8, 12).toString('ascii') === 'WAVE';
  } finally {
    fs.closeSync(fd);
  }
}

export async function cacheVisualAsset(
  sourceUrlOrPath: string,
  options: AssetCacheOptions = {}
): Promise<CachedVisualAsset> {
  const { bytes, contentType } = await loadSourceBytes(sourceUrlOrPath, options, 'visual asset');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const ext = resolveExtensionFromSource(sourceUrlOrPath, contentType, bytes, options.ext, '.bin');
  const filename = `${sha256}${ext}`;
  const visualDir = resolveVisualCacheDir(options.cacheDir);
  const filePath = path.join(visualDir, filename);

  const cached = fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
  if (!cached) {
    writeAtomicFile(filePath, bytes);
  }

  return {
    sha256,
    filePath,
    filename,
    loopbackUrl: `/cached-assets/${filename}`,
    bytes: fs.statSync(filePath).size,
    cached
  };
}

export function buildAudioNormalizeFfmpegArgs(inputPath: string, outputPath: string): string[] {
  return [
    '-y',
    '-loglevel', 'error',
    '-i', inputPath,
    '-ar', String(AUDIO_SAMPLE_RATE),
    '-ac', String(AUDIO_CHANNELS),
    '-c:a', 'pcm_s16le',
    outputPath
  ];
}

export async function cacheAndNormalizeAudio(
  sourceUrlOrPath: string,
  options: AssetCacheOptions = {}
): Promise<CachedAudioAsset> {
  const { bytes, contentType } = await loadSourceBytes(sourceUrlOrPath, options, 'audio asset');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const audioDir = resolveAudioCacheDir(options.cacheDir);
  fs.mkdirSync(audioDir, { recursive: true });
  const filePath = path.join(audioDir, `${sha256}.wav`);

  if (isValidRiffWav(filePath)) {
    return {
      sha256,
      filePath,
      sampleRate: AUDIO_SAMPLE_RATE,
      channels: AUDIO_CHANNELS,
      codec: 'pcm_s16le',
      bytes: fs.statSync(filePath).size,
      cached: true
    };
  }

  const inputExt = resolveExtensionFromSource(sourceUrlOrPath, contentType, bytes, options.ext, '.audio');
  const nonce = `${process.pid}-${Date.now()}`;
  const tmpInput = path.join(audioDir, `.tmp-in-${sha256}-${nonce}${inputExt}`);
  const tmpOutput = path.join(audioDir, `.tmp-out-${sha256}-${nonce}.wav`);

  try {
    fs.writeFileSync(tmpInput, bytes);
    const args = buildAudioNormalizeFfmpegArgs(tmpInput, tmpOutput);
    if (options.ffmpegRunner) {
      await options.ffmpegRunner(args);
    } else {
      await runFfmpegCommand(options.ffmpegBin || 'ffmpeg', args);
    }
    if (!isValidRiffWav(tmpOutput)) {
      throw new Error(`Normalized WAV output is missing or invalid: ${tmpOutput}`);
    }
    fs.renameSync(tmpOutput, filePath);
  } finally {
    for (const tempPath of [tmpInput, tmpOutput]) {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch (err) {
        swallow(err, 'yamanaka_asset_cache#cleanupTempAudio');
      }
    }
  }

  return {
    sha256,
    filePath,
    sampleRate: AUDIO_SAMPLE_RATE,
    channels: AUDIO_CHANNELS,
    codec: 'pcm_s16le',
    bytes: fs.statSync(filePath).size,
    cached: false
  };
}
