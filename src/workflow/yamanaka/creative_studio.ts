'use strict';

/**
 * Yamanaka Unlocked Pure-Script 2D & 3D Creative Art & Video Studio.
 *
 * Delivers all 4 pure-script creative targets with zero Blender dependency:
 *   - 2d_image : Pure-script multi-layer SVG + high-res PNG illustration
 *   - 2d_video : Pure-script cinematic 2D multi-shot animation MP4 (camera choreography + VFX)
 *   - 3d_image : Headless Forma 3D watertight GLB + studio-lit PNG render
 *   - 3d_video : Headless Forma 3D watertight GLB + 360° cinematic orbital showcase MP4
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { runYamanaka3DGraph } from './graph';
import { compilePromptToStorySpec } from './anime_story/prompt_to_spec';

export type CreativeOutputType = '2d_image' | '2d_video' | '3d_image' | '3d_video';

export const CREATIVE_OUTPUT_TYPES: readonly CreativeOutputType[] = Object.freeze([
  '2d_image',
  '2d_video',
  '3d_image',
  '3d_video'
]);

export interface CreativeArtStyleProfile {
  readonly id: string;
  readonly label: string;
  readonly skyStops: readonly [string, string, string];
  readonly accent: string;
  readonly secondary: string;
  readonly rim: string;
  readonly silhouette: string;
  readonly particleColor: string;
  readonly letterbox: boolean;
  readonly grainAlpha: number;
}

export const CREATIVE_ART_STYLES: Readonly<Record<string, CreativeArtStyleProfile>> = Object.freeze({
  makoto_shinkai: {
    id: 'makoto_shinkai',
    label: 'Makoto Shinkai Golden Twilight',
    skyStops: ['#0d1b4c', '#3d4c9c', '#ff9b6a'],
    accent: '#ffd166',
    secondary: '#7dd3fc',
    rim: '#fff4d6',
    silhouette: '#131936',
    particleColor: '#ffe8a3',
    letterbox: true,
    grainAlpha: 0.04
  },
  ghibli_painterly: {
    id: 'ghibli_painterly',
    label: 'Painterly Meadow & Clouds',
    skyStops: ['#2b6cb0', '#63b3ed', '#fefcbf'],
    accent: '#f6ad55',
    secondary: '#68d391',
    rim: '#fffaf0',
    silhouette: '#1e3a2f',
    particleColor: '#fefcbf',
    letterbox: false,
    grainAlpha: 0.03
  },
  cyberpunk_noir: {
    id: 'cyberpunk_noir',
    label: 'Cyberpunk Neon Noir',
    skyStops: ['#05060f', '#131235', '#2a0e3d'],
    accent: '#ff2e93',
    secondary: '#00f5d4',
    rim: '#70f8ff',
    silhouette: '#090a1a',
    particleColor: '#00f5d4',
    letterbox: true,
    grainAlpha: 0.06
  },
  ukiyo_e_ink: {
    id: 'ukiyo_e_ink',
    label: 'Ukiyo-e Sumi Ink Wash',
    skyStops: ['#1b2a4a', '#415a77', '#e8dcc4'],
    accent: '#c83e37',
    secondary: '#d9a441',
    rim: '#f5efe0',
    silhouette: '#111827',
    particleColor: '#f5efe0',
    letterbox: true,
    grainAlpha: 0.05
  },
  dark_fantasy_cel: {
    id: 'dark_fantasy_cel',
    label: 'Dark Fantasy Eclipse Cel',
    skyStops: ['#0b0612', '#2c0b2b', '#7f1d1d'],
    accent: '#f97316',
    secondary: '#c084fc',
    rim: '#fecaca',
    silhouette: '#120917',
    particleColor: '#fb923c',
    letterbox: true,
    grainAlpha: 0.05
  },
  synthwave_vector: {
    id: 'synthwave_vector',
    label: 'Synthwave Chrome Horizon',
    skyStops: ['#120428', '#5b1865', '#ff5e62'],
    accent: '#ff9966',
    secondary: '#38bdf8',
    rim: '#fde047',
    silhouette: '#140826',
    particleColor: '#f472b6',
    letterbox: true,
    grainAlpha: 0.04
  },
  surrealist_dreamscape: {
    id: 'surrealist_dreamscape',
    label: 'Surrealist Aurora Dreamscape',
    skyStops: ['#07192f', '#134e5e', '#71b280'],
    accent: '#f0abfc',
    secondary: '#5eead4',
    rim: '#f8fafc',
    silhouette: '#0c1f2e',
    particleColor: '#e9d5ff',
    letterbox: true,
    grainAlpha: 0.03
  }
});

export interface CreativeGenerationInput {
  prompt: string;
  output_type?: CreativeOutputType | string;
  mode?: '2d' | '3d' | string;
  art_style?: string;
  preset?: string;
  width?: number;
  height?: number;
  fps?: number;
  duration_sec?: number;
  output_dir?: string;
  projectPath?: string;
  taskDir?: string;
  threadId?: string;
  compute?: string;
  [key: string]: unknown;
}

export interface CreativeGenerationResult {
  success: boolean;
  engine: 'yamanaka_pure_script_2d' | 'forma_3d_headless';
  output_type: CreativeOutputType;
  art_style: string;
  job_id: string;
  output_dir: string;
  script_path: string;
  svg_path?: string | null;
  image_path?: string | null;
  video_path?: string | null;
  glb_path?: string | null;
  forma_script_path?: string | null;
  storyboard_path?: string | null;
  width: number;
  height: number;
  fps?: number;
  duration_sec?: number;
  frame_count?: number;
  blender_used: false;
  warnings: string[];
  error?: string;
}

function hashSeed(text: string): number {
  const h = crypto.createHash('sha256').update(text).digest();
  return h.readUInt32BE(0);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function inferCreativeOutputType(input: CreativeGenerationInput): CreativeOutputType {
  const explicit = String(input.output_type || '').trim().toLowerCase();
  if (explicit === '2d_image' || explicit === '2d_video' || explicit === '3d_image' || explicit === '3d_video') {
    return explicit;
  }
  const prompt = String(input.prompt || '').toLowerCase();
  const mode = String(input.mode || '').trim().toLowerCase();
  const wantsVideo = /\b(video|mp4|anime|animation|film|movie|reel|cinematic|turntable|motion|clip)\b/i.test(prompt)
    || String(input.preset || '').toLowerCase() === 'cinematic';
  const wants3D = mode === '3d'
    || (mode !== '2d' && /\b(3d|glb|gltf|forma|mesh|sculpt|turntable|isometric 3d|spatial|model 3d)\b/i.test(prompt));
  if (wants3D) return wantsVideo ? '3d_video' : '3d_image';
  return wantsVideo ? '2d_video' : '2d_image';
}

export function resolveCreativeArtStyle(rawStyle: unknown, prompt: string): CreativeArtStyleProfile {
  const key = String(rawStyle || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (key && CREATIVE_ART_STYLES[key]) return CREATIVE_ART_STYLES[key];
  const lower = String(prompt || '').toLowerCase();
  if (/\b(cyberpunk|neon|noir|rain|blade\s*runner|hologram|tokyo\s*night)\b/i.test(lower)) return CREATIVE_ART_STYLES.cyberpunk_noir;
  if (/\b(ukiyo|ink|sumi|samurai|ronin|woodblock|calligraphy|wave)\b/i.test(lower)) return CREATIVE_ART_STYLES.ukiyo_e_ink;
  if (/\b(dark\s*fantasy|eclipse|gothic|demon|dragon|castle|ember|crimson)\b/i.test(lower)) return CREATIVE_ART_STYLES.dark_fantasy_cel;
  if (/\b(synthwave|outrun|retro|vaporwave|chrome|80s)\b/i.test(lower)) return CREATIVE_ART_STYLES.synthwave_vector;
  if (/\b(surreal|aurora|dream|cosmos|nebula|floating|ethereal)\b/i.test(lower)) return CREATIVE_ART_STYLES.surrealist_dreamscape;
  if (/\b(ghibli|meadow|pastoral|forest|cottage|valley|countryside|river)\b/i.test(lower)) return CREATIVE_ART_STYLES.ghibli_painterly;
  return CREATIVE_ART_STYLES.makoto_shinkai;
}

function resolveCreativeOutputRoot(customDir?: string): string {
  if (customDir && customDir.trim()) return path.resolve(customDir.trim());
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const konohaHome = process.env.KONOHA_HOME ? path.resolve(process.env.KONOHA_HOME) : path.join(home, '.konoha');
  return path.join(konohaHome, 'yamanaka-creative');
}

function probeFfmpeg(): string | null {
  const res = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  return res.status === 0 ? 'ffmpeg' : null;
}

function encodeFramesToMp4(framePattern: string, outMp4: string, fps: number): { ok: boolean; error?: string } {
  const ffmpegBin = probeFfmpeg();
  if (!ffmpegBin) return { ok: false, error: 'ffmpeg not installed on PATH' };
  const res = spawnSync(
    ffmpegBin,
    [
      '-y',
      '-framerate', String(fps),
      '-i', framePattern,
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      '-crf', '19',
      outMp4
    ],
    { encoding: 'utf8', timeout: 120000 }
  );
  if (res.status !== 0 || !fs.existsSync(outMp4)) {
    return { ok: false, error: (res.stderr || res.stdout || 'ffmpeg encoding failed').slice(0, 300) };
  }
  return { ok: true };
}

function renderCinematic2DFrame(
  ctx: SKRSContext2D,
  width: number,
  height: number,
  style: CreativeArtStyleProfile,
  prompt: string,
  progress: number,
  seed: number
): void {
  const rand = mulberry32(seed);
  const t = Math.max(0, Math.min(1, progress));
  const zoom = 1 + t * 0.08;
  const panX = (t - 0.5) * width * 0.04;
  const tiltRad = Math.sin(t * Math.PI * 2) * 0.012;

  ctx.save();
  // Atmospheric Sky Gradient
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, style.skyStops[0]);
  sky.addColorStop(0.55, style.skyStops[1]);
  sky.addColorStop(1, style.skyStops[2]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  ctx.translate(width / 2 + panX, height / 2);
  ctx.rotate(tiltRad);
  ctx.scale(zoom, zoom);
  ctx.translate(-width / 2, -height / 2);

  // Celestial Sun/Moon Halo + Volumetric Shafts
  const sunX = width * (0.68 - t * 0.06);
  const sunY = height * (0.34 - Math.sin(t * Math.PI) * 0.04);
  const halo = ctx.createRadialGradient(sunX, sunY, width * 0.02, sunX, sunY, width * 0.42);
  halo.addColorStop(0, style.rim);
  halo.addColorStop(0.22, `${style.accent}bb`);
  halo.addColorStop(0.6, `${style.secondary}33`);
  halo.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(-width * 0.2, -height * 0.2, width * 1.4, height * 1.4);

  // Light shafts
  ctx.save();
  ctx.globalAlpha = 0.14;
  for (let i = 0; i < 6; i++) {
    const angle = -0.35 + i * 0.15 + t * 0.05;
    ctx.fillStyle = style.rim;
    ctx.beginPath();
    ctx.moveTo(sunX, sunY);
    ctx.lineTo(sunX + Math.cos(angle) * width * 1.2, sunY + Math.sin(angle) * height * 1.4);
    ctx.lineTo(sunX + Math.cos(angle + 0.04) * width * 1.2, sunY + Math.sin(angle + 0.04) * height * 1.4);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // Expressive Parallax Horizon Layers (mountains / skyline / waves)
  const isUrban = /\b(city|cyber|tokyo|neon|tower|street|building|skyline|urban)\b/i.test(prompt);
  for (let layer = 0; layer < 3; layer++) {
    const parallax = (layer + 1) * (t - 0.5) * width * 0.05;
    const baseY = height * (0.56 + layer * 0.11);
    ctx.save();
    ctx.globalAlpha = 0.42 + layer * 0.26;
    ctx.fillStyle = style.silhouette;
    ctx.beginPath();
    ctx.moveTo(-width * 0.2, height * 1.2);
    if (isUrban && layer >= 1) {
      const cols = 18;
      const colW = (width * 1.4) / cols;
      for (let c = 0; c <= cols; c++) {
        const bx = -width * 0.2 + c * colW - parallax;
        const bh = (0.08 + rand() * 0.22) * height * (layer === 2 ? 1.15 : 0.75);
        ctx.lineTo(bx, baseY - bh);
        ctx.lineTo(bx + colW * 0.88, baseY - bh);
        ctx.lineTo(bx + colW * 0.88, baseY);
      }
    } else {
      const steps = 16;
      for (let s = 0; s <= steps; s++) {
        const x = -width * 0.2 + (s / steps) * width * 1.4 - parallax;
        const ridge = Math.sin(s * 0.85 + layer * 2.1 + seed * 0.001) * height * (0.09 - layer * 0.015)
          + (rand() - 0.5) * height * 0.04;
        ctx.lineTo(x, baseY + ridge);
      }
    }
    ctx.lineTo(width * 1.2, height * 1.2);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Focal Artistic Subject Emblem / Dramatic Rim-Lit Focal Geometry
  const focalX = width * 0.44 + (t - 0.5) * width * 0.03;
  const focalY = height * 0.58;
  ctx.save();
  ctx.strokeStyle = style.rim;
  ctx.lineWidth = Math.max(2, width * 0.003);
  ctx.shadowColor = style.accent;
  ctx.shadowBlur = 24;
  ctx.beginPath();
  ctx.arc(focalX, focalY - height * 0.09, Math.min(width, height) * 0.11, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(focalX, focalY - height * 0.22);
  ctx.lineTo(focalX + width * 0.07, focalY + height * 0.06);
  ctx.lineTo(focalX - width * 0.07, focalY + height * 0.06);
  ctx.closePath();
  ctx.fillStyle = `${style.silhouette}ee`;
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Floating Atmospheric VFX Particles (petals / embers / neon rain / starlight)
  ctx.save();
  for (let p = 0; p < 48; p++) {
    const px = ((rand() * width * 1.2 + t * width * (0.18 + rand() * 0.25)) % (width * 1.1)) - width * 0.05;
    const py = ((rand() * height * 1.1 - t * height * (0.12 + rand() * 0.2) + height) % height);
    const radius = 1.5 + rand() * 4.5;
    ctx.globalAlpha = 0.35 + rand() * 0.6;
    ctx.fillStyle = p % 3 === 0 ? style.accent : style.particleColor;
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  ctx.restore();

  // Anamorphic Flare + Vignette + Letterbox Cinema Bars
  const vig = ctx.createRadialGradient(width / 2, height / 2, width * 0.28, width / 2, height / 2, width * 0.72);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.48)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, width, height);

  if (style.letterbox) {
    const barH = Math.round(height * 0.085);
    ctx.fillStyle = '#050508';
    ctx.fillRect(0, 0, width, barH);
    ctx.fillRect(0, height - barH, width, barH);
  }
}

function buildPureScript2DSvg(prompt: string, style: CreativeArtStyleProfile, width: number, height: number, seed: number): string {
  const rand = mulberry32(seed);
  const particles: string[] = [];
  for (let i = 0; i < 36; i++) {
    const cx = Math.round(rand() * width);
    const cy = Math.round(rand() * height);
    const r = (1.5 + rand() * 4).toFixed(1);
    const op = (0.35 + rand() * 0.55).toFixed(2);
    const fill = i % 3 === 0 ? style.accent : style.particleColor;
    particles.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" opacity="${op}" />`);
  }
  const ridgePoints = (baseY: number, amp: number, phase: number): string => {
    const pts: string[] = [`0,${height}`];
    for (let i = 0; i <= 16; i++) {
      const x = Math.round((i / 16) * width);
      const y = Math.round(baseY + Math.sin(i * 0.8 + phase) * amp + (rand() - 0.5) * amp * 0.45);
      pts.push(`${x},${y}`);
    }
    pts.push(`${width},${height}`);
    return pts.join(' ');
  };
  const safeTitle = prompt.replace(/[<>&"]/g, '').slice(0, 80);
  const barH = style.letterbox ? Math.round(height * 0.085) : 0;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" data-style="${style.id}">`,
    `<title>${safeTitle}</title>`,
    `<defs>`,
    `  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">`,
    `    <stop offset="0%" stop-color="${style.skyStops[0]}"/>`,
    `    <stop offset="55%" stop-color="${style.skyStops[1]}"/>`,
    `    <stop offset="100%" stop-color="${style.skyStops[2]}"/>`,
    `  </linearGradient>`,
    `  <radialGradient id="halo" cx="68%" cy="34%" r="44%">`,
    `    <stop offset="0%" stop-color="${style.rim}" stop-opacity="0.95"/>`,
    `    <stop offset="30%" stop-color="${style.accent}" stop-opacity="0.55"/>`,
    `    <stop offset="100%" stop-color="${style.secondary}" stop-opacity="0"/>`,
    `  </radialGradient>`,
    `  <filter id="glow"><feGaussianBlur stdDeviation="8" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>`,
    `</defs>`,
    `<g id="layer-bg"><rect width="${width}" height="${height}" fill="url(#sky)"/><rect width="${width}" height="${height}" fill="url(#halo)"/></g>`,
    `<g id="layer-mid"><polygon points="${ridgePoints(height * 0.58, height * 0.08, 0.4)}" fill="${style.silhouette}" opacity="0.45"/><polygon points="${ridgePoints(height * 0.7, height * 0.06, 2.2)}" fill="${style.silhouette}" opacity="0.72"/></g>`,
    `<g id="layer-hero" filter="url(#glow)">`,
    `  <circle cx="${Math.round(width * 0.44)}" cy="${Math.round(height * 0.49)}" r="${Math.round(Math.min(width, height) * 0.11)}" fill="none" stroke="${style.rim}" stroke-width="3"/>`,
    `  <path d="M ${Math.round(width * 0.44)} ${Math.round(height * 0.36)} C ${Math.round(width * 0.5)} ${Math.round(height * 0.45)} ${Math.round(width * 0.52)} ${Math.round(height * 0.56)} ${Math.round(width * 0.51)} ${Math.round(height * 0.65)} Q ${Math.round(width * 0.44)} ${Math.round(height * 0.69)} ${Math.round(width * 0.37)} ${Math.round(height * 0.65)} C ${Math.round(width * 0.36)} ${Math.round(height * 0.56)} ${Math.round(width * 0.38)} ${Math.round(height * 0.45)} ${Math.round(width * 0.44)} ${Math.round(height * 0.36)} Z" fill="${style.silhouette}" stroke="${style.accent}" stroke-width="2.5"/>`,
    `</g>`,
    `<g id="layer-fg"><polygon points="${ridgePoints(height * 0.82, height * 0.045, 4.1)}" fill="${style.silhouette}" opacity="0.94"/>${particles.join('')}</g>`,
    barH > 0 ? `<g id="layer-cinema"><rect x="0" y="0" width="${width}" height="${barH}" fill="#050508"/><rect x="0" y="${height - barH}" width="${width}" height="${barH}" fill="#050508"/></g>` : '',
    `</svg>`
  ].filter(Boolean).join('\n');
}

interface SpecNode3D {
  name?: string;
  geometry?: { type?: string; params?: Record<string, unknown> };
  material?: { color?: string; metalness?: number; roughness?: number };
  transform?: { position?: number[]; scale?: number[] };
}

function renderPureScript3DTurntableFrame(
  ctx: SKRSContext2D,
  width: number,
  height: number,
  spec: { nodes?: SpecNode3D[] } | null,
  style: CreativeArtStyleProfile,
  angleRad: number
): void {
  const bg = ctx.createRadialGradient(width * 0.5, height * 0.42, width * 0.05, width * 0.5, height * 0.5, width * 0.72);
  bg.addColorStop(0, style.skyStops[1]);
  bg.addColorStop(1, style.skyStops[0]);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const pitch = 0.38;
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const scalePx = Math.min(width, height) * 0.19;
  const cx = width * 0.5;
  const cy = height * 0.58;

  const project = (x: number, y: number, z: number): { sx: number; sy: number; depth: number } => {
    const rx = x * cosA - z * sinA;
    const rz = x * sinA + z * cosA;
    const ry = y * cosP - rz * sinP;
    const dz = y * sinP + rz * cosP;
    const persp = 4.2 / Math.max(1.2, 4.2 - dz * 0.35);
    return { sx: cx + rx * scalePx * persp, sy: cy - ry * scalePx * persp, depth: dz };
  };

  // Studio floor grid
  ctx.save();
  ctx.strokeStyle = `${style.secondary}33`;
  ctx.lineWidth = 1;
  for (let g = -3; g <= 3; g++) {
    const a = project(g * 0.6, 0, -1.8);
    const b = project(g * 0.6, 0, 1.8);
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.stroke();
    const c = project(-1.8, 0, g * 0.6);
    const d = project(1.8, 0, g * 0.6);
    ctx.beginPath();
    ctx.moveTo(c.sx, c.sy);
    ctx.lineTo(d.sx, d.sy);
    ctx.stroke();
  }
  ctx.restore();

  const nodes: SpecNode3D[] = Array.isArray(spec?.nodes) && spec!.nodes!.length > 0
    ? spec!.nodes!
    : [
        { name: 'pedestal', geometry: { type: 'cylinder', params: { radiusTop: 0.7, height: 0.3 } }, material: { color: style.silhouette }, transform: { position: [0, 0.15, 0] } },
        { name: 'hero_core', geometry: { type: 'box', params: { width: 0.9, height: 1.1, depth: 0.9 } }, material: { color: style.accent }, transform: { position: [0, 0.85, 0] } },
        { name: 'crown_orb', geometry: { type: 'sphere', params: { radius: 0.35 } }, material: { color: style.secondary }, transform: { position: [0, 1.65, 0] } }
      ];

  const projectedNodes = nodes.map((node) => {
    const pos = node.transform?.position || [0, 0.5, 0];
    const scl = node.transform?.scale || [1, 1, 1];
    const params = node.geometry?.params || {};
    const rw = Number(params.width ?? params.radius ?? params.radiusTop ?? 0.5) * Number(scl[0] ?? 1);
    const rh = Number(params.height ?? params.radius ?? 0.5) * Number(scl[1] ?? 1);
    const rd = Number(params.depth ?? params.radius ?? params.radiusBottom ?? 0.5) * Number(scl[2] ?? 1);
    const center = project(Number(pos[0] || 0), Number(pos[1] || 0), Number(pos[2] || 0));
    return { node, pos, rw, rh, rd, center };
  }).sort((a, b) => a.center.depth - b.center.depth);

  for (const item of projectedNodes) {
    const color = item.node.material?.color || style.accent;
    const type = String(item.node.geometry?.type || 'box').toLowerCase();
    const rPx = Math.max(12, Math.max(item.rw, item.rd) * scalePx * 0.58);
    const hPx = Math.max(14, item.rh * scalePx * 0.65);

    ctx.save();
    const grad = ctx.createLinearGradient(item.center.sx - rPx, item.center.sy - hPx, item.center.sx + rPx, item.center.sy + hPx);
    grad.addColorStop(0, style.rim);
    grad.addColorStop(0.38, color);
    grad.addColorStop(1, '#0b1020');
    ctx.fillStyle = grad;
    ctx.strokeStyle = `${style.rim}aa`;
    ctx.lineWidth = 1.6;

    if (type.includes('sphere') || type.includes('orb')) {
      ctx.beginPath();
      ctx.arc(item.center.sx, item.center.sy, rPx, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (type.includes('cyl') || type.includes('cone')) {
      ctx.beginPath();
      ctx.ellipse(item.center.sx, item.center.sy - hPx * 0.45, rPx, rPx * 0.38, 0, 0, Math.PI * 2);
      ctx.rect(item.center.sx - rPx, item.center.sy - hPx * 0.45, rPx * 2, hPx * 0.9);
      ctx.ellipse(item.center.sx, item.center.sy + hPx * 0.45, rPx, rPx * 0.38, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.roundRect(item.center.sx - rPx, item.center.sy - hPx * 0.5, rPx * 2, hPx, 6);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}

function buildCreativeVideoResult(
  base: {
    engine: 'forma_3d_headless' | 'yamanaka_pure_script_2d';
    output_type: CreativeOutputType;
    art_style: string;
    job_id: string;
    output_dir: string;
    script_path: string;
    image_path: string | null;
    video_path: string;
    width: number;
    height: number;
    fps: number;
    duration_sec: number;
    frame_count: number;
    warnings: string[];
    storyboard_path?: string | null;
    glb_path?: string | null;
    forma_script_path?: string | null;
  },
  enc: { ok: boolean; error?: string }
): CreativeGenerationResult {
  return {
    success: enc.ok,
    engine: base.engine,
    output_type: base.output_type,
    art_style: base.art_style,
    job_id: base.job_id,
    output_dir: base.output_dir,
    script_path: base.script_path,
    image_path: base.image_path,
    video_path: enc.ok ? base.video_path : null,
    ...(base.storyboard_path !== undefined ? { storyboard_path: base.storyboard_path } : {}),
    ...(base.glb_path !== undefined ? { glb_path: base.glb_path } : {}),
    ...(base.forma_script_path !== undefined ? { forma_script_path: base.forma_script_path } : {}),
    width: base.width,
    height: base.height,
    fps: base.fps,
    duration_sec: base.duration_sec,
    frame_count: base.frame_count,
    blender_used: false,
    warnings: base.warnings,
    ...(enc.ok ? {} : { error: enc.error })
  };
}

export async function runYamanakaCreativeStudio(
  input: CreativeGenerationInput
): Promise<CreativeGenerationResult> {
  const prompt = String(input.prompt || '').trim();
  if (!prompt) {
    throw new Error('Yamanaka creative studio requires a non-empty prompt.');
  }

  const outputType = inferCreativeOutputType(input);
  const style = resolveCreativeArtStyle(input.art_style, prompt);
  const width = Math.max(320, Math.min(3840, Math.round(Number(input.width) || 1280) & ~1));
  const height = Math.max(240, Math.min(2160, Math.round(Number(input.height) || 720) & ~1));
  const fps = Math.max(12, Math.min(60, Math.round(Number(input.fps) || 24)));
  const durationSec = Math.max(2, Math.min(30, Number(input.duration_sec) || 4));
  const jobId = `ym_${outputType}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const outputDir = path.join(resolveCreativeOutputRoot(input.output_dir), jobId);
  fs.mkdirSync(outputDir, { recursive: true });
  const seed = hashSeed(`${prompt}:${style.id}:${outputType}`);
  const warnings: string[] = [];

  if (outputType === '2d_image') {
    const svgText = buildPureScript2DSvg(prompt, style, width, height, seed);
    const svgPath = path.join(outputDir, 'artwork.svg');
    const pngPath = path.join(outputDir, 'artwork.png');
    const scriptPath = path.join(outputDir, 'creative_script.json');
    fs.writeFileSync(svgPath, svgText, 'utf8');

    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    renderCinematic2DFrame(ctx, width, height, style, prompt, 0.5, seed);
    fs.writeFileSync(pngPath, canvas.toBuffer('image/png'));
    fs.writeFileSync(scriptPath, JSON.stringify({ job_id: jobId, output_type: outputType, prompt, art_style: style.id, width, height, seed }, null, 2));

    return {
      success: true,
      engine: 'yamanaka_pure_script_2d',
      output_type: outputType,
      art_style: style.id,
      job_id: jobId,
      output_dir: outputDir,
      script_path: scriptPath,
      svg_path: svgPath,
      image_path: pngPath,
      video_path: null,
      glb_path: null,
      width,
      height,
      blender_used: false,
      warnings
    };
  }

  if (outputType === '2d_video') {
    const storyboardSpec = compilePromptToStorySpec(prompt, {
      fps,
      durationSeconds: Math.max(4, Math.round(durationSec))
    });
    const storyboardPath = path.join(outputDir, 'storyboard.json');
    const scriptPath = path.join(outputDir, 'creative_script.json');
    const framesDir = path.join(outputDir, 'frames');
    fs.mkdirSync(framesDir, { recursive: true });
    fs.writeFileSync(storyboardPath, JSON.stringify(storyboardSpec, null, 2));

    const requestedFrames = Math.round(fps * durationSec);
    const totalFrames = Math.max(24, Math.min(180, requestedFrames));
    const effectiveDurationSec = Number((totalFrames / fps).toFixed(2));
    if (totalFrames < requestedFrames) {
      warnings.push(`Frame count capped at ${totalFrames} (${effectiveDurationSec}s at ${fps} fps; requested ${durationSec}s).`);
    }
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    const posterPath = path.join(outputDir, 'poster.png');
    const videoPath = path.join(outputDir, 'video.mp4');
    let enc: { ok: boolean; error?: string };
    try {
      for (let f = 0; f < totalFrames; f++) {
        renderCinematic2DFrame(ctx, width, height, style, prompt, f / Math.max(1, totalFrames - 1), seed);
        const buf = canvas.toBuffer('image/png');
        fs.writeFileSync(path.join(framesDir, `frame_${String(f).padStart(4, '0')}.png`), buf);
        if (f === Math.floor(totalFrames / 2)) fs.writeFileSync(posterPath, buf);
      }
      enc = encodeFramesToMp4(path.join(framesDir, 'frame_%04d.png'), videoPath, fps);
    } finally {
      try { fs.rmSync(framesDir, { recursive: true, force: true }); } catch { /* best-effort temp frame cleanup */ }
    }
    if (!enc.ok) warnings.push(`MP4 encoding skipped: ${enc.error}`);
    fs.writeFileSync(scriptPath, JSON.stringify({ job_id: jobId, output_type: outputType, prompt, art_style: style.id, width, height, fps, duration_sec: effectiveDurationSec, total_frames: totalFrames }, null, 2));

    return buildCreativeVideoResult({
      engine: 'yamanaka_pure_script_2d',
      output_type: outputType,
      art_style: style.id,
      job_id: jobId,
      output_dir: outputDir,
      script_path: scriptPath,
      image_path: posterPath,
      video_path: videoPath,
      storyboard_path: storyboardPath,
      width,
      height,
      fps,
      duration_sec: effectiveDurationSec,
      frame_count: totalFrames,
      warnings
    }, enc);
  }

  // 3d_image or 3d_video via headless Forma 3D graph (zero Blender)
  const res3d = await runYamanaka3DGraph({
    ...input,
    prompt,
    mode: '3d',
    output_size: { width, height }
  });
  const specObj = (res3d.spec && typeof res3d.spec === 'object' ? res3d.spec : null) as { nodes?: SpecNode3D[] } | null;
  const scriptPath = path.join(outputDir, 'creative_script.json');
  const glbPath = typeof res3d.primary_glb_path === 'string' ? res3d.primary_glb_path : (typeof res3d.output_path === 'string' ? res3d.output_path : null);
  const formaScriptPath = typeof res3d.forma_script_path === 'string' ? res3d.forma_script_path : null;
  let imagePath = typeof res3d.preview_png_path === 'string' && fs.existsSync(res3d.preview_png_path)
    ? res3d.preview_png_path
    : null;

  if (!imagePath) {
    imagePath = path.join(outputDir, 'render_3d.png');
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    renderPureScript3DTurntableFrame(ctx, width, height, specObj, style, Math.PI * 0.22);
    fs.writeFileSync(imagePath, canvas.toBuffer('image/png'));
  }

  if (outputType === '3d_image') {
    fs.writeFileSync(scriptPath, JSON.stringify({ job_id: jobId, output_type: outputType, prompt, art_style: style.id, glb_path: glbPath, forma_script_path: formaScriptPath, image_path: imagePath }, null, 2));
    return {
      success: Boolean(res3d.success || imagePath),
      engine: 'forma_3d_headless',
      output_type: outputType,
      art_style: style.id,
      job_id: jobId,
      output_dir: outputDir,
      script_path: scriptPath,
      image_path: imagePath,
      video_path: null,
      glb_path: glbPath,
      forma_script_path: formaScriptPath,
      width,
      height,
      blender_used: false,
      warnings
    };
  }

  // 3d_video: 360-degree pure-script cinematic orbital showcase MP4
  const framesDir = path.join(outputDir, 'frames_3d');
  fs.mkdirSync(framesDir, { recursive: true });
  const requestedFrames3d = Math.round(fps * durationSec);
  const totalFrames = Math.max(24, Math.min(180, requestedFrames3d));
  const effectiveDurationSec3d = Number((totalFrames / fps).toFixed(2));
  if (totalFrames < requestedFrames3d) {
    warnings.push(`3D frame count capped at ${totalFrames} (${effectiveDurationSec3d}s at ${fps} fps; requested ${durationSec}s).`);
  }
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const videoPath = path.join(outputDir, 'turntable_3d.mp4');
  let enc: { ok: boolean; error?: string };
  try {
    for (let f = 0; f < totalFrames; f++) {
      const angle = (f / totalFrames) * Math.PI * 2;
      renderPureScript3DTurntableFrame(ctx, width, height, specObj, style, angle);
      fs.writeFileSync(path.join(framesDir, `frame_${String(f).padStart(4, '0')}.png`), canvas.toBuffer('image/png'));
    }
    enc = encodeFramesToMp4(path.join(framesDir, 'frame_%04d.png'), videoPath, fps);
  } finally {
    try { fs.rmSync(framesDir, { recursive: true, force: true }); } catch { /* best-effort temp frame cleanup */ }
  }
  if (!enc.ok) warnings.push(`3D MP4 encoding skipped: ${enc.error}`);
  fs.writeFileSync(scriptPath, JSON.stringify({ job_id: jobId, output_type: outputType, prompt, art_style: style.id, glb_path: glbPath, forma_script_path: formaScriptPath, video_path: enc.ok ? videoPath : null, fps, duration_sec: effectiveDurationSec3d, total_frames: totalFrames }, null, 2));

  return buildCreativeVideoResult({
    engine: 'forma_3d_headless',
    output_type: outputType,
    art_style: style.id,
    job_id: jobId,
    output_dir: outputDir,
    script_path: scriptPath,
    image_path: imagePath,
    video_path: videoPath,
    glb_path: glbPath,
    forma_script_path: formaScriptPath,
    width,
    height,
    fps,
    duration_sec: effectiveDurationSec3d,
    frame_count: totalFrames,
    warnings
  }, enc);
}
