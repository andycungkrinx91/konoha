'use strict';

/**
 * Shared helpers for the Konoha asset-generation scripts (Node.js port).
 *
 * Replaces the PIL/Pillow-based helpers from the original Python scripts:
 *  - DejaVu Sans Mono font registration (@napi-rs/canvas)
 *  - ANSI SGR escape-sequence parsing (two variants, unified via options)
 *  - Bracket-tag markup parsing ([cyan]...[/cyan] etc.)
 *  - Optimized GIF saving via gifenc (~ PIL adaptive 256-color palettes)
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');
const { GIFEncoder, quantize, applyPalette } = require('gifenc');
const { validateAnimatedWebP } = require('../../dist/src/workflow/tokubetsu-scribe/document_engine');

const FONT_PATH = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf';
const BOLD_FONT_PATH = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf';

const FONT_FAMILY = 'DejaVuSansMono';
const BOLD_FONT_FAMILY = 'DejaVuSansMono-Bold';

let fontsRegistered = false;

/** Register the DejaVu Sans Mono TTFs with @napi-rs/canvas (idempotent). */
function registerFonts() {
  if (fontsRegistered) return;
  if (!fs.existsSync(FONT_PATH)) {
    throw new Error(`Font not found: ${FONT_PATH}`);
  }
  GlobalFonts.registerFromPath(FONT_PATH, FONT_FAMILY);
  if (fs.existsSync(BOLD_FONT_PATH)) {
    GlobalFonts.registerFromPath(BOLD_FONT_PATH, BOLD_FONT_FAMILY);
  } else {
    // Fall back to the regular face (PIL would raise; we degrade gracefully).
    GlobalFonts.registerFromPath(FONT_PATH, BOLD_FONT_FAMILY);
  }
  fontsRegistered = true;
}

/** Build a canvas font string, e.g. `13px "DejaVuSansMono-Bold"`. */
function canvasFont(size, bold) {
  registerFonts();
  return `${size}px "${bold ? BOLD_FONT_FAMILY : FONT_FAMILY}"`;
}

/** Convert an [r, g, b] array (JSON color tuples) to a CSS color string. */
function css(rgb) {
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}

/* ------------------------------------------------------------------ *
 * ANSI SGR parsing (render_fullscreen_assets.py / generate_real_demo_gifs.py)
 * ------------------------------------------------------------------ */

/**
 * Strip trailing CR and non-SGR control sequences.
 * Port of clean_line_text() from generate_real_demo_gifs.py.
 */
function cleanLineText(line) {
  return line
    .replace(/\r/g, '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[\?25[hl]/g, '')
    .replace(/\x1b\[[0-9;]*[ABCDGJK]/g, '');
}

/**
 * Parse text containing ANSI escape sequences into styled segments.
 *
 * Both original implementations (generate_real_demo_gifs.py and
 * render_fullscreen_assets.py) are semantically identical: code 0 resets,
 * 1 bold, 2 dim (muted color + bold off), 30-37/90-97 mapped via the
 * 16-color table, 38;2;r;g;b truecolor (clamped 0-255), 39 default color.
 * The only difference: the real_gifs variant cleans the line first.
 *
 * @param {string} text
 * @param {{ ansi16: Object, defaultText: number[], mutedColor: number[], clean?: boolean }} opts
 * @returns {{ text: string, color: number[], bold: boolean }[]}
 */
function parseTruecolor(codes, i) {
  try {
    const r = Number.parseInt(codes[i + 2], 10);
    const g = Number.parseInt(codes[i + 3], 10);
    const b = Number.parseInt(codes[i + 4], 10);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [
        Math.max(0, Math.min(255, r)),
        Math.max(0, Math.min(255, g)),
        Math.max(0, Math.min(255, b)),
      ];
    }
  } catch {
    /* skip malformed truecolor sequence */
  }
  return null;
}

function parseAnsiColorCode(codes, i, state, opts) {
  let codeStr = codes[i] || '0';
  const code = Number.parseInt(codeStr, 10);
  if (Number.isNaN(code)) return 1;

  if (code === 0) {
    state.currentColor = opts.defaultText;
    state.currentBold = false;
  } else if (code === 1) {
    state.currentBold = true;
  } else if (code === 2) {
    state.currentBold = false;
    state.currentColor = opts.mutedColor;
  } else if (Object.prototype.hasOwnProperty.call(opts.ansi16, code)) {
    state.currentColor = opts.ansi16[code];
  } else if (code === 38 && i + 4 < codes.length && codes[i + 1] === '2') {
    const color = parseTruecolor(codes, i);
    if (color) {
      state.currentColor = color;
      return 5;
    }
  } else if (code === 39) {
    state.currentColor = opts.defaultText;
  }
  return 1;
}

interface StyledSegment {
  text: string;
  color: number[];
  bold: boolean;
}

function parseAnsiToSegments(text, opts): StyledSegment[] {
  const { ansi16, defaultText, mutedColor, clean = false } = opts;
  if (clean) text = cleanLineText(text);

  const segments: StyledSegment[] = [];
  const pattern = /\x1b\[([0-9;]*)m/g;
  const state = { currentColor: defaultText, currentBold: false };
  let lastIdx = 0;
  let m;

  while ((m = pattern.exec(text)) !== null) {
    const start = m.index;
    if (start > lastIdx) {
      const chunk = text.slice(lastIdx, start);
      if (chunk) segments.push({ text: chunk, color: state.currentColor, bold: state.currentBold });
    }

    const group = m[1];
    const codes = group ? group.split(';') : ['0'];
    let i = 0;
    while (i < codes.length) {
      i += parseAnsiColorCode(codes, i, state, { ansi16, defaultText, mutedColor });
    }

    lastIdx = m.index + m[0].length;
  }

  if (lastIdx < text.length) {
    const chunk = text.slice(lastIdx);
    if (chunk) segments.push({ text: chunk, color: state.currentColor, bold: state.currentBold });
  }

  return segments;
}

/* ------------------------------------------------------------------ *
 * Bracket-tag markup parsing (parse_line_colors)
 * ------------------------------------------------------------------ */

const TAG_PATTERN = /(\[(cyan|green|amber|purple|red|muted|bold)\](.*?)\[\/\2\])/;

/**
 * Parse bracket-tag markup into styled segments.
 *
 * Port of parse_line_colors() — identical in generate_all_command_screenshots.py,
 * generate_screenshots.py and render_uniform_core_screenshots.py (only the
 * default-color constant name differed).
 *
 * @param {string} text
 * @param {{ default: number[], cyan: number[], green: number[], amber: number[],
 *           purple: number[], red: number[], muted: number[] }} palette
 * @returns {{ text: string, color: number[], bold: boolean }[]}
 */
function parseTagLine(text, palette): StyledSegment[] {
  const segments: StyledSegment[] = [];
  const pattern = new RegExp(TAG_PATTERN.source, 'g');
  let lastIdx = 0;
  let m;

  while ((m = pattern.exec(text)) !== null) {
    const start = m.index;
    const end = m.index + m[0].length;
    if (start > lastIdx) {
      const gap = text.slice(lastIdx, start);
      if (gap) segments.push({ text: gap, color: palette.default, bold: false });
    }

    const tag = m[2];
    const content = m[3];
    let color = palette.default;
    let isBold = false;
    if (tag === 'cyan') color = palette.cyan;
    else if (tag === 'green') color = palette.green;
    else if (tag === 'amber') color = palette.amber;
    else if (tag === 'purple') color = palette.purple;
    else if (tag === 'red') color = palette.red;
    else if (tag === 'muted') color = palette.muted;
    else if (tag === 'bold') isBold = true; // color stays default
    segments.push({ text: content, color, bold: isBold });
    lastIdx = end;
  }

  if (lastIdx < text.length) {
    const gap = text.slice(lastIdx);
    if (gap) segments.push({ text: gap, color: palette.default, bold: false });
  }

  return segments;
}

/* ------------------------------------------------------------------ *
 * Canvas draw helpers (PIL ImageDraw equivalents)
 * ------------------------------------------------------------------ */

/** Create a solid-color canvas (Image.new RGB). */
function solidCanvas(width, height, rgb) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = css(rgb);
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

/** Draw a filled ellipse from a PIL-style [x1, y1, x2, y2] box. */
function drawEllipse(ctx, box, rgb) {
  ctx.fillStyle = css(rgb);
  ctx.beginPath();
  ctx.ellipse((box[0] + box[2]) / 2, (box[1] + box[3]) / 2, (box[2] - box[0]) / 2, (box[3] - box[1]) / 2, 0, 0, Math.PI * 2);
  ctx.fill();
}

/** Draw a horizontal divider line (ImageDraw.line with width). */
function drawHLine(ctx, x1, x2, ...rest) {
  const [y, rgb, width = 1] = rest;
  ctx.strokeStyle = css(rgb);
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
}

/** Draw one styled segment; returns the advance width (getbbox-based). */
function drawSegment(ctx, x, y, ...rest) {
  const [segment, fontSize] = rest;
  ctx.font = canvasFont(fontSize, segment.bold);
  ctx.fillStyle = css(segment.color);
  ctx.fillText(segment.text, x, y);
  return ctx.measureText(segment.text).width;
}

/** Measure the rendered width of a string in a given font. */
function textWidth(ctx, text, fontSize, bold) {
  ctx.font = canvasFont(fontSize, bold);
  return ctx.measureText(text).width;
}

/* ------------------------------------------------------------------ *
 * GIF saving (save_optimized_gif)
 * ------------------------------------------------------------------ */

/**
 * Save frames as an optimized looping GIF (gifenc, adaptive 256-color
 * palettes per frame — equivalent to PIL's ADAPTIVE quantization).
 *
 * @param {{ canvas: any, duration: number }[]} frames
 * @param {string} outPath
 */
function saveGif(frames, outPath) {
  const gif = GIFEncoder();
  for (const frame of frames) {
    const { canvas, duration } = frame;
    const { width, height } = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    const palette = quantize(data, 256, { format: 'rgb565' });
    const index = applyPalette(data, palette, 'rgb565');
    gif.writeFrame(index, width, height, { palette, delay: duration });
  }
  gif.finish();
  fs.writeFileSync(outPath, gif.bytes());

  const sizeKb = fs.statSync(outPath).size / 1024;
  console.log(`  ✓ Saved ${path.basename(outPath)} (${frames.length} frames, ${sizeKb.toFixed(1)} KB)`);
}

/**
 * Save frames as a canonical Animated WebP file using FFmpeg libwebp_anim.
 *
 * @param {{ canvas: any, duration: number }[]} frames
 * @param {string} outPath
 */
function saveWebP(frames, outPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-webp-'));
  try {
    const listFile = path.join(tmpDir, 'frames.txt');
    let listContent = '';
    for (let i = 0; i < frames.length; i++) {
      const framePath = path.join(tmpDir, `frame_${String(i).padStart(5, '0')}.png`);
      fs.writeFileSync(framePath, frames[i].canvas.toBuffer('image/png'));
      const durationSec = Math.max(0.04, ((frames[i].duration || 100) / 1000));
      listContent += `file '${framePath}'\nduration ${durationSec.toFixed(3)}\n`;
    }
    // Repeat last frame for ffmpeg concat demuxer convention
    if (frames.length > 0) {
      const lastPath = path.join(tmpDir, `frame_${String(frames.length - 1).padStart(5, '0')}.png`);
      listContent += `file '${lastPath}'\n`;
    }
    fs.writeFileSync(listFile, listContent);

    const ffmpegRes = spawnSync('ffmpeg', [
      '-y',
      '-f', 'concat',
      '-safe', '0',
      '-i', listFile,
      '-vcodec', 'libwebp_anim',
      '-lossless', '0',
      '-compression_level', '6',
      '-q:v', '90',
      '-preset', 'drawing',
      '-loop', '0',
      outPath
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    if (ffmpegRes.status !== 0) {
      throw new Error(`FFmpeg failed to encode WebP: ${ffmpegRes.stderr ? ffmpegRes.stderr.toString() : 'unknown error'}`);
    }

    validateAnimatedWebP(outPath);
    const sizeKb = fs.statSync(outPath).size / 1024;
    console.log(`  ✓ Saved ${path.basename(outPath)} (${frames.length} frames, ${sizeKb.toFixed(1)} KB)`);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {
      // Best-effort cleanup of temporary frame directory
    }
  }
}

/* ------------------------------------------------------------------ *
 * Data access
 * ------------------------------------------------------------------ */

const data = require('./data.json');

module.exports = {
  data,
  FONT_PATH,
  BOLD_FONT_PATH,
  FONT_FAMILY,
  BOLD_FONT_FAMILY,
  registerFonts,
  canvasFont,
  css,
  cleanLineText,
  parseAnsiToSegments,
  parseTagLine,
  TAG_PATTERN,
  solidCanvas,
  drawEllipse,
  drawHLine,
  drawSegment,
  textWidth,
  saveGif,
  saveWebP,
};
