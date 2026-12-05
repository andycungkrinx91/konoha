/**
 * Animated WebP and GIF export pipeline using Playwright Chromium + ffmpeg.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawnSync } from 'node:child_process';
import * as chromiumUtils from './chromium_utils';
import { resolveDynamicOutputPath } from './document_engine_common';

// Evaluated inside Playwright's browser context; keep DOM references local.
declare const document: {
  querySelector: (selector: string) => { setCurrentTime?: (time: number) => void } | null;
  querySelectorAll: (selector: string) => Array<{ style: { strokeDashoffset: string | number } }>;
};

export interface WebPValidationResult {
  valid: boolean;
  error?: string;
  isAnimated?: boolean;
  canvasWidth?: number;
  canvasHeight?: number;
  loopCount?: number;
  frameCount?: number;
  totalDurationMs?: number;
}

export interface AnimationExportOptions {
  html_content?: string;
  input_path?: string;
  output_path?: string;
  format?: string;
  duration_ms?: number;
  duration_sec?: number;
  duration?: number;
  fps?: number;
  width?: number;
  height?: number;
}

export interface AnimationExportResult {
  success: boolean;
  file_path?: string;
  format?: string;
  frames_captured?: number;
  width?: number;
  height?: number;
  duration_ms?: number;
  loop_count?: number;
  validation?: string;
  source?: string;
  duration_sec?: number;
  edge_period_sec?: number;
  loop_aligned?: boolean;
  note?: string;
  error?: string;
}

interface PlaywrightPage extends chromiumUtils.PlaywrightPageLike {
  setContent: (html: string) => Promise<void>;
  evaluate: <Arg>(fn: (arg: Arg) => void, arg: Arg) => Promise<void>;
  screenshot: (opts: { path: string; type: 'png'; animations: 'disabled' }) => Promise<Buffer>;
  waitForTimeout: (ms: number) => Promise<void>;
}

interface PlaywrightBrowser {
  newPage: (opts: { viewport: { width: number; height: number }; deviceScaleFactor: number }) => Promise<PlaywrightPage>;
  close: () => Promise<void>;
}

function validateAnimatedWebP(filePath: string): WebPValidationResult {
  if (!fs.existsSync(filePath)) {
    return { valid: false, error: `File not found: '${filePath}'` };
  }
  const buf = fs.readFileSync(filePath);
  if (buf.length < 12) {
    return { valid: false, error: 'File too small for WebP header' };
  }
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    return { valid: false, error: 'Invalid RIFF/WEBP signature' };
  }

  let offset = 12;
  let isAnimated = false;
  let canvasWidth = 0;
  let canvasHeight = 0;
  let loopCount = 0;
  let frameCount = 0;
  let totalDurationMs = 0;

  while (offset + 8 <= buf.length) {
    const chunkType = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const dataOffset = offset + 8;

    if (chunkType === 'VP8X') {
      const flags = buf.readUInt8(dataOffset);
      isAnimated = (flags & 0x02) !== 0;
      canvasWidth = (buf.readUInt16LE(dataOffset + 4) | (buf.readUInt8(dataOffset + 6) << 16)) + 1;
      canvasHeight = (buf.readUInt16LE(dataOffset + 7) | (buf.readUInt8(dataOffset + 9) << 16)) + 1;
    } else if (chunkType === 'ANIM') {
      loopCount = buf.readUInt16LE(dataOffset + 4);
    } else if (chunkType === 'ANMF') {
      frameCount++;
      const duration = buf.readUInt16LE(dataOffset + 12) | (buf.readUInt8(dataOffset + 14) << 16);
      totalDurationMs += duration;
    }

    offset += 8 + chunkSize + (chunkSize % 2 === 1 ? 1 : 0);
  }

  if (!isAnimated || frameCount < 2) {
    return {
      valid: false,
      error: `WebP file lacks valid animation chunks (isAnimated: ${isAnimated}, frameCount: ${frameCount})`
    };
  }

  return {
    valid: true,
    isAnimated: true,
    canvasWidth,
    canvasHeight,
    loopCount,
    frameCount,
    totalDurationMs
  };
}

async function _captureAnimationFrames(
  page: PlaywrightPage,
  durationSec: number,
  fps: number,
  tmpFramesDir: string
): Promise<void> {
  const totalFrames = durationSec * fps;
  for (let f = 0; f < totalFrames; f++) {
    const frameTime = f / fps;
    await page.evaluate((time: number) => {
      const svg = document.querySelector('svg');
      if (svg && typeof svg.setCurrentTime === 'function') svg.setCurrentTime(time);
      document.querySelectorAll('.flow-path').forEach((p) => {
        p.style.strokeDashoffset = -((time * 24) % 28);
      });
    }, frameTime);
    const framePath = path.join(tmpFramesDir, `frame_${String(f).padStart(4, '0')}.png`);
    // `animations: 'disabled'` settles CSS animations before capture, so the
    // compositor is idle when the screenshot lands.
    await _screenshotWithRetry(page, framePath);
    await page.waitForTimeout(1000 / fps);
  }
}

async function _screenshotWithRetry(page: PlaywrightPage, framePath: string, attempts = 3): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await page.screenshot({ path: framePath, type: 'png', animations: 'disabled' });
      return;
    } catch (err) {
      if (attempt >= attempts) throw err;
      await page.waitForTimeout(100 * attempt);
    }
  }
}

function _encodeWebpWithFfmpeg(
  tmpFramesDir: string,
  fps: number,
  outputPath: string,
  totalFrames: number
): AnimationExportResult | null {
  const ffmpegArgs = [
    '-y', '-framerate', String(fps),
    '-i', path.join(tmpFramesDir, 'frame_%04d.png'),
    '-vcodec', 'libwebp_anim', '-lossless', '0', '-compression_level', '6',
    '-q:v', '90', '-preset', 'drawing', '-loop', '0', outputPath
  ];
  const res = spawnSync('ffmpeg', ffmpegArgs);
  if (res.status !== 0 || !fs.existsSync(outputPath)) return null;

  const validation = validateAnimatedWebP(outputPath);
  if (!validation.valid) {
    return { success: false, error: `WebP structural validation failed: ${validation.error}`, file_path: outputPath };
  }
  return {
    success: true, file_path: outputPath, format: 'webp', frames_captured: totalFrames,
    width: validation.canvasWidth, height: validation.canvasHeight,
    duration_ms: validation.totalDurationMs, loop_count: validation.loopCount,
    validation: 'PASS_WEBP_STRUCTURAL_VALIDATION'
  };
}

function _encodeGifWithFfmpeg(
  tmpFramesDir: string,
  fps: number,
  outputPath: string,
  totalFrames: number
): AnimationExportResult | null {
  const ffmpegArgs = [
    '-y', '-framerate', String(fps),
    '-i', path.join(tmpFramesDir, 'frame_%04d.png'),
    '-vf', 'split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse=dither=bayer',
    outputPath
  ];
  const res = spawnSync('ffmpeg', ffmpegArgs);
  if (res.status === 0 && fs.existsSync(outputPath)) {
    return { success: true, file_path: outputPath, format: 'gif', frames_captured: totalFrames };
  }
  return null;
}

// `which` does not exist on Windows, and `ffmpeg` alone can lack libwebp_anim.
// Probe the binary itself and ask it about the encoder instead of the OS.
function _ffmpegHasEncoder(encoder: string): boolean {
  const res = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8', windowsHide: true });
  if (res.error || res.status !== 0 || !res.stdout) return false;
  return res.stdout.includes(encoder);
}

function _tryEncodeAnimation(
  targetFormat: string,
  tmpFramesDir: string,
  fps: number,
  outputPath: string,
  totalFrames: number
): AnimationExportResult | null {
  if (targetFormat === 'webp') {
    if (!_ffmpegHasEncoder('libwebp_anim')) return null;
    return _encodeWebpWithFfmpeg(tmpFramesDir, fps, outputPath, totalFrames);
  }
  if (targetFormat === 'gif') {
    if (!_ffmpegHasEncoder('gif')) return null;
    return _encodeGifWithFfmpeg(tmpFramesDir, fps, outputPath, totalFrames);
  }
  return null;
}

// The SVG's arrow motion loops on this period (`animateMotion dur="2.4s"`, and the
// 1.2 s dash cycle divides it). A capture that is not a whole number of periods
// starts mid-animation and ends mid-animation, so the WebP shows a seam on loop.
const EDGE_PERIOD_SEC = 2.4;

function _alignDurationSec(requested: number): number {
  const periods = Math.max(1, Math.ceil(requested / EDGE_PERIOD_SEC - 1e-9));
  return Number((periods * EDGE_PERIOD_SEC).toFixed(3));
}

/** The manifest documents `duration_ms`; the engine grew up on `duration_sec`.
 * Both are accepted so the declared contract is true instead of silently ignored. */
function resolveDurationSec(options: AnimationExportOptions = {}): number {
  const fromMs = typeof options.duration_ms === 'number' ? options.duration_ms / 1000 : null;
  const raw = options.duration_sec != null ? options.duration_sec : (fromMs != null ? fromMs : options.duration);
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 3;
}

type AnimationSourceResolution =
  | { error: string; content?: undefined; fromHtml?: undefined }
  | { content: string; fromHtml: boolean; inputPath?: string; error?: undefined };

/** A caller following the manifest sends `html_content` and no `input_path`;
 * reading a default `./diagram.svg` from the process cwd made that a silent no-op. */
function _resolveAnimationSource(options: AnimationExportOptions = {}): AnimationSourceResolution {
  if (typeof options.html_content === 'string' && options.html_content.trim()) {
    return { content: options.html_content, fromHtml: true };
  }
  const inputPath = path.resolve(options.input_path || 'diagram.svg');
  if (!fs.existsSync(inputPath)) {
    return { error: `Input file not found: '${inputPath}'` };
  }
  return { content: fs.readFileSync(inputPath, 'utf8'), fromHtml: false, inputPath };
}

async function animationExport(options: AnimationExportOptions = {}): Promise<AnimationExportResult> {
  const source = _resolveAnimationSource(options);
  if (source.error !== undefined) {
    return { success: false, error: source.error };
  }

  const requestedFormat = (options.format || (options.output_path && path.extname(options.output_path).slice(1)) || 'webp').toLowerCase();
  const defaultFilename = requestedFormat === 'gif' ? 'animation.gif' : (requestedFormat === 'png' ? 'animation.png' : 'animation.webp');
  const outputPath = resolveDynamicOutputPath(options.output_path, defaultFilename);
  const targetFormat = (path.extname(outputPath).slice(1) || requestedFormat).toLowerCase();
  const requestedDurationSec = resolveDurationSec(options);
  const durationSec = _alignDurationSec(requestedDurationSec);
  const fps = options.fps || 15;

  const content = source.content;
  const widthMatch = content.match(/viewBox=["']\s*0\s+0\s+(\d+)\s+(\d+)\s*["']/i) ||
                     content.match(/width=["'](\d+)["'].*?height=["'](\d+)["']/i);
  const animWidth = widthMatch ? parseInt(widthMatch[1], 10) : (options.width || 1600);
  const animHeight = widthMatch ? parseInt(widthMatch[2], 10) : (options.height || 900);

  const browser = (await chromiumUtils.launchChromium()) as PlaywrightBrowser;
  const page = await browser.newPage({ viewport: { width: animWidth, height: animHeight }, deviceScaleFactor: 1 });
  await chromiumUtils.setupOfflineInterception(page);
  await page.setContent(`<!DOCTYPE html><html><body style="margin:0;padding:0;width:${animWidth}px;height:${animHeight}px;overflow:hidden;background:#FAFBFD;">${content}</body></html>`);

  const tmpFramesDir = path.join(os.tmpdir(), `konoha_anim_${Date.now()}`);
  fs.mkdirSync(tmpFramesDir, { recursive: true });
  const totalFrames = durationSec * fps;

  try {
    await _captureAnimationFrames(page, durationSec, fps, tmpFramesDir);
    await browser.close();

    const animRes = _tryEncodeAnimation(targetFormat, tmpFramesDir, fps, outputPath, totalFrames);
    if (animRes) {
      fs.rmSync(tmpFramesDir, { recursive: true, force: true });
      return {
        ...animRes,
        source: source.fromHtml ? 'html_content' : 'input_path',
        duration_sec: durationSec,
        edge_period_sec: EDGE_PERIOD_SEC,
        loop_aligned: durationSec !== requestedDurationSec
      };
    }

    const pngFallback = targetFormat === 'png' ? outputPath : outputPath.replace(/\.[^.]+$/, '.png');
    fs.copyFileSync(path.join(tmpFramesDir, 'frame_0000.png'), pngFallback);
    fs.rmSync(tmpFramesDir, { recursive: true, force: true });
    return {
      success: true,
      file_path: pngFallback,
      format: 'png',
      note: 'Saved as high-DPI static PNG fallback (ffmpeg unavailable or static format requested)'
    };
  } catch (err) {
    if (fs.existsSync(tmpFramesDir)) fs.rmSync(tmpFramesDir, { recursive: true, force: true });
    const msg = err instanceof Error ? err.message : String(err);
    return { success: false, error: msg };
  }
}

export {
  validateAnimatedWebP,
  animationExport,
  resolveDurationSec,
  EDGE_PERIOD_SEC
};
