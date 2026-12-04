/**
 * Multi-layer 2D SVG/Canvas anime film compositing engine for Yamanaka 2D Studio.
 * Extracts 3+ semantic parallax depth planes from LLM SVG scenes (or splits flat
 * SVGs into bg/mid/hero/fg layers), applies directed camera-rail parallax, whip-pan
 * shot transitions, trauma shake, volumetric lighting, VFX particles, and anime speed lines.
 */
import type { EpisodeFrameState, EpisodeVfxTheme } from './threlteEpisodeDirector.ts';
import type { PromptArtPalette, PromptVisualPlan, ShotFraming } from './promptArtAnalyzer.ts';

export type ParallaxLayerRole = 'bg' | 'mid' | 'hero' | 'fg';

export interface SvgLayerInput {
  bg?: string | null;
  mid?: string | null;
  hero?: string | null;
  fg?: string | null;
}

export interface ResolvedSvgParallaxLayers {
  mode: 'explicit_layers' | 'grouped_svg' | 'auto_split' | 'monolithic';
  viewBox: string;
  bg: string | null;
  mid: string | null;
  hero: string | null;
  fg: string | null;
}

export interface DepthLayerMotion {
  offsetX: number;
  offsetY: number;
  scale: number;
  rotRad: number;
}

export interface AnimeCameraMotionPlan {
  shotTransitionAlpha: number;
  whipShiftPx: number;
  baseZoom: number;
  rollRad: number;
  shakePxX: number;
  shakePxY: number;
  layers: Record<ParallaxLayerRole, DepthLayerMotion>;
}

const DEFAULT_VIEWBOX = '0 0 640 360';
const BG_GROUP_RE = /^(?:layer[-_]?bg|bg|background|sky|backdrop|horizon|distant)\b/i;
const MID_GROUP_RE = /^(?:layer[-_]?mid|mid|midground|scenery|environment|buildings|trees|props)\b/i;
const HERO_GROUP_RE = /^(?:layer[-_]?hero|hero|subject|character|characters|focal|main|protagonist)\b/i;
const FG_GROUP_RE = /^(?:layer[-_]?fg|fg|foreground|overlay|vfx|effects|foliage|framing|particles)\b/i;
const FULL_BG_RECT_RE = /^<rect\b[^>]*width\s*=\s*["'](?:100%|640|1280|1920)["'][^>]*height\s*=\s*["'](?:100%|360|720|1080)["'][^>]*\/?>$/i;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function toHexColor(colorInt: number): string {
  return '#' + (colorInt & 0xffffff).toString(16).padStart(6, '0');
}

function extractViewBox(svg: string): string {
  const m = svg.match(/\bviewBox\s*=\s*["']([^"']+)["']/i);
  return m && m[1].trim() ? m[1].trim() : DEFAULT_VIEWBOX;
}

function extractSvgInner(svg: string): string {
  const openIdx = svg.search(/<svg\b/i);
  if (openIdx === -1) return svg.trim();
  const tagEnd = svg.indexOf('>', openIdx);
  const closeIdx = svg.lastIndexOf('</svg>');
  if (tagEnd === -1 || closeIdx <= tagEnd) return svg.trim();
  return svg.slice(tagEnd + 1, closeIdx).trim();
}

function wrapLayerAsSvg(innerContent: string, defsBlock: string, viewBox: string): string | null {
  const clean = innerContent.trim();
  if (!clean) return null;
  if (/^<svg\b/i.test(clean) && /<\/svg>\s*$/i.test(clean)) {
    return clean;
  }
  const hasDefsAlready = /<defs\b/i.test(clean);
  const body = !hasDefsAlready && defsBlock ? `${defsBlock}\n${clean}` : clean;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="640" height="360">${body}</svg>`;
}

function findBalancedTagEnd(inner: string, tagName: string, initialEnd: number): number {
  const len = inner.length;
  let depth = 1;
  const openRe = new RegExp(`<${tagName}\\b`, 'gi');
  const closeRe = new RegExp(`</${tagName}\\s*>`, 'gi');
  let scan = initialEnd;

  while (depth > 0 && scan < len) {
    openRe.lastIndex = scan;
    closeRe.lastIndex = scan;
    const nextOpen = openRe.exec(inner);
    const nextClose = closeRe.exec(inner);
    if (!nextClose) return len;
    if (!nextOpen || nextClose.index < nextOpen.index) {
      depth -= 1;
      scan = nextClose.index + nextClose[0].length;
      continue;
    }
    const openGt = inner.indexOf('>', nextOpen.index);
    if (openGt !== -1 && inner[openGt - 1] !== '/') {
      depth += 1;
    }
    scan = openGt === -1 ? nextOpen.index + 1 : openGt + 1;
  }
  return scan;
}

/**
 * Splits top-level SVG child elements using balanced tag depth tracking so
 * nested `<g>` groups stay intact without regex corruption.
 */
function splitTopLevelSvgElements(inner: string): { defsBlock: string; nodes: string[] } {
  const defsChunks: string[] = [];
  const nodes: string[] = [];
  let idx = 0;
  const len = inner.length;

  while (idx < len) {
    const nextLt = inner.indexOf('<', idx);
    if (nextLt === -1) break;
    if (inner.startsWith('<!--', nextLt)) {
      const endComment = inner.indexOf('-->', nextLt + 4);
      idx = endComment === -1 ? len : endComment + 3;
      continue;
    }
    if (inner[nextLt + 1] === '/' || inner[nextLt + 1] === '!' || inner[nextLt + 1] === '?') {
      const gt = inner.indexOf('>', nextLt);
      idx = gt === -1 ? len : gt + 1;
      continue;
    }

    const startTagMatch = inner.slice(nextLt).match(/^<([a-zA-Z0-9:_-]+)\b([^>]*)>/);
    if (!startTagMatch) {
      idx = nextLt + 1;
      continue;
    }

    const tagName = startTagMatch[1];
    const isSelfClosing = startTagMatch[0].endsWith('/>');
    const rawEnd = nextLt + startTagMatch[0].length;
    const endIdx = isSelfClosing ? rawEnd : findBalancedTagEnd(inner, tagName, rawEnd);

    const elementMarkup = inner.slice(nextLt, endIdx).trim();
    if (/^(?:defs|style)$/i.test(tagName)) {
      defsChunks.push(elementMarkup);
    } else if (elementMarkup) {
      nodes.push(elementMarkup);
    }
    idx = endIdx;
  }

  return { defsBlock: defsChunks.join('\n'), nodes };
}

function detectSemanticGroupRole(nodeMarkup: string): ParallaxLayerRole | null {
  const openTagMatch = nodeMarkup.match(/^<g\b([^>]*)>/i);
  if (!openTagMatch) return null;
  const attrs = openTagMatch[1];
  const idMatch = attrs.match(/\b(?:id|data-layer|class)\s*=\s*["']([^"']+)["']/i);
  if (!idMatch) return null;
  const ident = idMatch[1].trim();
  if (BG_GROUP_RE.test(ident)) return 'bg';
  if (MID_GROUP_RE.test(ident)) return 'mid';
  if (HERO_GROUP_RE.test(ident)) return 'hero';
  if (FG_GROUP_RE.test(ident)) return 'fg';
  return null;
}

/**
 * Extracts bg/mid/hero/fg transparent SVG planes from either explicit layer props,
 * semantic `<g id="layer-...">` groups, or automatic painter-order depth slicing.
 */
export function extractSvgDepthLayers(
  rawSvg: string | null | undefined,
  explicitLayers?: SvgLayerInput | null
): ResolvedSvgParallaxLayers {
  const sourceSvg = typeof rawSvg === 'string' && rawSvg.trim().startsWith('<svg') ? rawSvg.trim() : null;
  const viewBox = sourceSvg ? extractViewBox(sourceSvg) : DEFAULT_VIEWBOX;

  if (explicitLayers && typeof explicitLayers === 'object') {
    const bg = typeof explicitLayers.bg === 'string' ? wrapLayerAsSvg(explicitLayers.bg, '', viewBox) : null;
    const mid = typeof explicitLayers.mid === 'string' ? wrapLayerAsSvg(explicitLayers.mid, '', viewBox) : null;
    const hero = typeof explicitLayers.hero === 'string' ? wrapLayerAsSvg(explicitLayers.hero, '', viewBox) : null;
    const fg = typeof explicitLayers.fg === 'string' ? wrapLayerAsSvg(explicitLayers.fg, '', viewBox) : null;
    const count = [bg, mid, hero, fg].filter(Boolean).length;
    if (count >= 2) {
      return { mode: 'explicit_layers', viewBox, bg, mid, hero, fg };
    }
  }

  if (!sourceSvg) {
    return { mode: 'monolithic', viewBox, bg: null, mid: null, hero: null, fg: null };
  }

  const { defsBlock, nodes } = splitTopLevelSvgElements(extractSvgInner(sourceSvg));
  const buckets: Record<ParallaxLayerRole, string[]> = { bg: [], mid: [], hero: [], fg: [] };
  const unmatched: Array<{ idx: number; node: string }> = [];

  for (let i = 0; i < nodes.length; i += 1) {
    const role = detectSemanticGroupRole(nodes[i]);
    if (role) {
      buckets[role].push(nodes[i]);
    } else {
      unmatched.push({ idx: i, node: nodes[i] });
    }
  }

  const semanticCount = (['bg', 'mid', 'hero', 'fg'] as ParallaxLayerRole[])
    .filter((r) => buckets[r].length > 0)
    .length;

  if (semanticCount >= 2) {
    for (const item of unmatched) {
      const ratio = item.idx / Math.max(1, nodes.length - 1);
      if (ratio < 0.25 || FULL_BG_RECT_RE.test(item.node)) buckets.bg.push(item.node);
      else if (ratio < 0.65) buckets.mid.push(item.node);
      else if (ratio < 0.9) buckets.hero.push(item.node);
      else buckets.fg.push(item.node);
    }
    return {
      mode: 'grouped_svg',
      viewBox,
      bg: wrapLayerAsSvg(buckets.bg.join('\n'), defsBlock, viewBox),
      mid: wrapLayerAsSvg(buckets.mid.join('\n'), defsBlock, viewBox),
      hero: wrapLayerAsSvg(buckets.hero.join('\n'), defsBlock, viewBox),
      fg: wrapLayerAsSvg(buckets.fg.join('\n'), defsBlock, viewBox)
    };
  }

  if (nodes.length >= 4) {
    const bgCut = Math.max(1, Math.floor(nodes.length * 0.25));
    const midCut = Math.max(bgCut + 1, Math.floor(nodes.length * 0.62));
    const heroCut = Math.max(midCut + 1, Math.floor(nodes.length * 0.88));
    return {
      mode: 'auto_split',
      viewBox,
      bg: wrapLayerAsSvg(nodes.slice(0, bgCut).join('\n'), defsBlock, viewBox),
      mid: wrapLayerAsSvg(nodes.slice(bgCut, midCut).join('\n'), defsBlock, viewBox),
      hero: wrapLayerAsSvg(nodes.slice(midCut, heroCut).join('\n'), defsBlock, viewBox),
      fg: wrapLayerAsSvg(nodes.slice(heroCut).join('\n'), defsBlock, viewBox)
    };
  }

  return {
    mode: 'monolithic',
    viewBox,
    bg: null,
    mid: null,
    hero: sourceSvg,
    fg: null
  };
}

/**
 * Computes camera push/pan, Dutch tilt, trauma shake, whip-pan entry transitions,
 * and 4-plane depth parallax multipliers from EpisodeFrameState.
 */
export function computeAnimeCameraMotionPlan(
  state: Pick<
    EpisodeFrameState,
    'timeSec' | 'shotIndex' | 'shotProgress' | 'cameraPosition' | 'dutchDeg' | 'fov' | 'trauma' | 'shakeOffset' | 'beatPulse' | 'sceneType' | 'activeMotion'
  >,
  framing: ShotFraming,
  width: number,
  height: number
): AnimeCameraMotionPlan {
  const t = state.timeSec || 0;
  const sp = clamp(state.shotProgress || 0, 0, 1);
  const camX = clamp((state.cameraPosition?.[0] || 0) / 2.8, -1, 1);
  const camY = clamp(((state.cameraPosition?.[1] ?? 1.32) - 1.32) / 1.0, -1, 1);
  const fovPush = clamp((44 - (state.fov || 42)) / 24, -0.1, 0.25);
  const highEnergy = /(action|combat|chase|dash)/i.test(`${state.sceneType} ${state.activeMotion || ''}`);

  const shotEntryT = state.shotIndex > 0 ? clamp(1 - sp / 0.14, 0, 1) : 0;
  const whipEase = shotEntryT * shotEntryT;
  const whipDir = state.shotIndex % 2 === 0 ? 1 : -1;
  const whipShiftPx = whipEase * width * (highEnergy ? 0.18 : 0.09) * whipDir;

  const baseZoom = Math.max(1.08, framing.zoom * 0.92 + sp * (highEnergy ? 0.16 : 0.1) + fovPush * 0.35 + (state.beatPulse || 0) * 0.045);
  const shakePxX = (state.shakeOffset?.[0] || 0) * width * 0.09;
  const shakePxY = (state.shakeOffset?.[1] || 0) * height * 0.09;
  const rollRad = ((state.dutchDeg || 0) * Math.PI) / 180 + framing.tiltRad * 0.45;

  const basePanPxX = (framing.panX * 0.45 - camX * 0.09) * width;
  const basePanPxY = (framing.panY * 0.45 + camY * 0.06) * height;
  const breathY = Math.sin(t * (highEnergy ? 4.2 : 2.3)) * height * (highEnergy ? 0.012 : 0.007);
  const breathX = Math.cos(t * (highEnergy ? 3.1 : 1.4)) * width * (highEnergy ? 0.008 : 0.004);

  return {
    shotTransitionAlpha: shotEntryT,
    whipShiftPx,
    baseZoom,
    rollRad,
    shakePxX,
    shakePxY,
    layers: {
      bg: {
        offsetX: basePanPxX * 0.22 + whipShiftPx * 0.25 + shakePxX * 0.25,
        offsetY: basePanPxY * 0.22 + shakePxY * 0.25,
        scale: Math.max(1.1, 1.06 + (baseZoom - 1) * 0.25),
        rotRad: rollRad * 0.22,
      },
      mid: {
        offsetX: basePanPxX * 0.56 + whipShiftPx * 0.65 + shakePxX * 0.6,
        offsetY: basePanPxY * 0.56 + shakePxY * 0.6,
        scale: Math.max(1.12, 1.04 + (baseZoom - 1) * 0.58),
        rotRad: rollRad * 0.58,
      },
      hero: {
        offsetX: basePanPxX + breathX + whipShiftPx + shakePxX,
        offsetY: basePanPxY + breathY + shakePxY,
        scale: baseZoom + (state.beatPulse || 0) * 0.03,
        rotRad: rollRad + Math.sin(t * 2.1) * 0.008,
      },
      fg: {
        offsetX: basePanPxX * 1.45 - Math.sin(t * 1.7) * width * 0.016 + whipShiftPx * 1.35 + shakePxX * 1.25,
        offsetY: basePanPxY * 1.45 + Math.cos(t * 1.4) * height * 0.01 + shakePxY * 1.25,
        scale: Math.max(1.16, baseZoom * 1.05 + sp * 0.08),
        rotRad: rollRad * 1.15,
      }
    }
  };
}

export function buildStandaloneFrameState(
  plan: PromptVisualPlan,
  timeSec: number,
  shotIndex: number
): EpisodeFrameState {
  const t = Number.isFinite(timeSec) ? timeSec : 0;
  const idx = Number.isFinite(shotIndex) ? Math.floor(shotIndex) : 0;
  const sceneType = plan.preset === 'cinematic' ? 'action' : (plan.category === 'character' ? 'dialogue' : 'ambient');
  return {
    frameIndex: Math.round(t * 24),
    totalFrames: 96,
    fps: 24,
    timeSec: t,
    progress: (t % 4) / 4,
    shotId: String(idx + 1),
    shotIndex: idx,
    shotProgress: (t % 2) / 2,
    sceneType,
    vfxTheme: plan.preset === 'product_shot' || plan.preset === 'logo_3d' ? 'dust_motes' : (plan.subjects.hasNight ? 'rain' : 'petals'),
    lightingPreset: plan.subjects.hasNight ? 'cyberpunk' : 'anime-cel',
    lightConfig: {
      id: 'anime-cel',
      label: 'Anime Cel',
      bg: 0x0f172a,
      ambient: [0xffffff, 0.8],
      hemi: [0xfef3c7, 0x312e81, 0.7],
      key: [0xfff7ed, 2.2, [6, 9, 6]],
      fill: [0x60a5fa, 1.2, [-6, 4, 3]],
      rim: [0xf472b6, 2.0, [-2, 6, -7]],
      gridPrimary: 0x38bdf8,
      gridSecondary: 0x1e1b4b,
      outlineHex: 0x090d16
    },
    cameraPosition: [Math.sin(t * 0.9) * 1.4, 1.32 + Math.cos(t * 0.7) * 0.14, 5.8],
    cameraTarget: [0, 0.94, 0],
    dutchDeg: plan.preset === 'cinematic' ? Math.sin(t * 0.8 + idx) * 2.2 : 0,
    fov: 40,
    trauma: 0,
    shakeOffset: [0, 0, 0],
    beatPulse: 0,
    impactFlash: false,
    bloomStrength: 0.45,
    bokehFocus: 5.5,
    bokehAperture: 0.00028,
    actors: []
  };
}

/**
 * Draws a pre-loaded layer bitmap fullscreen with overscan parallax transform,
 * avoiding white-bordered card thumbnails in anime/cinematic compositions.
 */
export function drawOverscannedLayerImage(
  ctx: CanvasRenderingContext2D,
  img: CanvasImageSource,
  imgW: number,
  imgH: number,
  w: number,
  h: number,
  motion: DepthLayerMotion,
  alpha = 1
): void {
  const safeW = Math.max(1, imgW);
  const safeH = Math.max(1, imgH);
  const coverScale = Math.max(w / safeW, h / safeH);
  const drawW = safeW * coverScale;
  const drawH = safeH * coverScale;

  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.translate(w * 0.5 + motion.offsetX, h * 0.5 + motion.offsetY);
  ctx.rotate(motion.rotRad);
  ctx.scale(motion.scale, motion.scale);
  ctx.drawImage(img, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
  ctx.restore();
}

/**
 * Renders anime atmospheric lighting rays, multi-depth VFX particles, radial action
 * speed lines, beat-pulse glow, and widescreen vignette across ALL 2D canvas modes.
 */
export function drawAnimeFilmOverlays(
  ctx: CanvasRenderingContext2D,
  state: EpisodeFrameState,
  w: number,
  h: number,
  compact: boolean,
  palette?: PromptArtPalette
): void {
  const t = state.timeSec || 0;
  const theme: EpisodeVfxTheme = state.vfxTheme || 'ambient';
  const rimHex = palette?.accent || toHexColor(state.lightConfig.rim[0]);
  const keyHex = palette?.highlight || toHexColor(state.lightConfig.key[0]);
  const beat = clamp(state.beatPulse || 0, 0, 1);
  const trauma = clamp(state.trauma || 0, 0, 1);

  if (!compact) {
    // Volumetric diagonal sunbeam / rim shaft drifting across camera pan
    ctx.save();
    const sweepShift = Math.sin(t * 0.55 + state.shotIndex * 1.3) * w * 0.14;
    const beamX = w * 0.25 + sweepShift;
    const beamGrad = ctx.createLinearGradient(beamX, 0, beamX + w * 0.28, h);
    beamGrad.addColorStop(0, `${keyHex}26`);
    beamGrad.addColorStop(0.55, `${rimHex}12`);
    beamGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = beamGrad;
    ctx.beginPath();
    ctx.moveTo(beamX - w * 0.08, 0);
    ctx.lineTo(beamX + w * 0.14, 0);
    ctx.lineTo(beamX + w * 0.42, h);
    ctx.lineTo(beamX + w * 0.12, h);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Time-driven depth-sorted VFX particles
  if (theme !== 'none') {
    const count = compact ? 14 : 36;
    ctx.save();
    for (let i = 0; i < count; i += 1) {
      const seed = (i * 2654435761) >>> 0;
      const depth = 0.45 + (i % 4) * 0.35;
      const baseX = ((seed % 1000) / 1000) * w;
      const baseY = (((seed >>> 8) % 1000) / 1000) * h;
      const speed = (22 + (i % 5) * 11) * depth;

      if (theme === 'rain') {
        const rx = ((baseX - t * 95 * depth) % w + w) % w;
        const ry = (baseY + t * 420 * depth) % h;
        ctx.strokeStyle = `rgba(147, 197, 253, ${0.28 + depth * 0.24})`;
        ctx.lineWidth = 0.8 + depth * 0.65;
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(rx - 6 * depth, ry + 18 * depth);
        ctx.stroke();
      } else if (theme === 'petals') {
        const px = ((baseX + Math.sin(t * 1.5 + i) * 32 + t * speed) % w + w) % w;
        const py = (baseY + t * (speed * 0.95)) % h;
        ctx.fillStyle = i % 3 === 0 ? 'rgba(253, 186, 212, 0.82)' : 'rgba(244, 114, 182, 0.65)';
        ctx.beginPath();
        ctx.ellipse(px, py, 4.8 * depth, 2.3 * depth, t * 1.4 + i, 0, Math.PI * 2);
        ctx.fill();
      } else if (theme === 'embers') {
        const ex = ((baseX + Math.sin(t * 2.2 + i) * 24) % w + w) % w;
        const ey = h - ((baseY + t * (speed * 2.0)) % h);
        ctx.fillStyle = i % 2 === 0 ? 'rgba(251, 146, 60, 0.88)' : 'rgba(253, 224, 71, 0.78)';
        ctx.beginPath();
        ctx.arc(ex, ey, 2.1 * depth + beat * 1.1, 0, Math.PI * 2);
        ctx.fill();
      } else if (theme === 'runic') {
        const angle = t * 1.1 + (i / count) * Math.PI * 2;
        const radius = Math.min(w, h) * (0.2 + (i % 3) * 0.08);
        const cx = w * 0.5 + Math.cos(angle) * radius;
        const cy = h * 0.52 + Math.sin(angle) * (radius * 0.44);
        ctx.fillStyle = i % 2 === 0 ? 'rgba(56, 189, 248, 0.75)' : 'rgba(192, 132, 252, 0.7)';
        ctx.fillRect(cx - 2.5, cy - 2.5, 5, 5);
      } else {
        const dx = ((baseX + Math.sin(t * 0.75 + i) * 24) % w + w) % w;
        const dy = ((baseY + Math.cos(t * 0.55 + i) * 18) % h + h) % h;
        ctx.fillStyle = theme === 'dust_motes' ? 'rgba(254, 243, 199, 0.48)' : 'rgba(248, 250, 252, 0.45)';
        ctx.beginPath();
        ctx.arc(dx, dy, 1.8 * depth, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // Radial anime speed lines during combat/action, dashes, trauma, or beat hits
  const motion = String(state.activeMotion || '').toLowerCase();
  const isKineticAction = /(action|combat|chase)/i.test(state.sceneType)
    || /(run|dash|combat|ult)/i.test(motion)
    || beat > 0.1
    || trauma > 0.18;

  if (!compact && isKineticAction) {
    const lineCount = 34;
    const intensity = clamp(
      Math.max(beat * 0.9, trauma * 0.85, /(dash|combat|ult)/i.test(motion) ? 0.58 : 0.36),
      0.2,
      0.95
    );
    const maxR = Math.hypot(w, h) * 0.58;
    const innerR = Math.min(w, h) * (0.31 - intensity * 0.08);
    ctx.save();
    ctx.translate(w * 0.5, h * 0.48);
    for (let i = 0; i < lineCount; i += 1) {
      const a = (i / lineCount) * Math.PI * 2 + Math.sin(t * 9 + i) * 0.04;
      const pulse = 0.55 + 0.45 * Math.sin(t * 14 + i * 2.1);
      const r0 = innerR + (i % 3) * 16 + pulse * 14;
      ctx.strokeStyle = i % 4 === 0
        ? `rgba(255, 255, 255, ${0.42 * intensity})`
        : `${rimHex}${Math.round(clamp(0.32 * intensity, 0.12, 0.6) * 255).toString(16).padStart(2, '0')}`;
      ctx.lineWidth = 1.1 + (i % 3) * 0.7;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0 * 0.72);
      ctx.lineTo(Math.cos(a) * maxR, Math.sin(a) * maxR * 0.72);
      ctx.stroke();
    }
    ctx.restore();
  }

  if (!compact) {
    // Cinematic vignette + beat pulse rim
    const vig = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.34, w * 0.5, h * 0.5, Math.hypot(w, h) * 0.58);
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(1, `rgba(2, 6, 23, ${0.34 + beat * 0.12})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, w, h);

    // Subtle shot-cut whip transition flash at incoming shot boundary
    if (state.shotIndex > 0 && state.shotProgress < 0.08) {
      const flashAlpha = (1 - state.shotProgress / 0.08) * 0.24;
      ctx.fillStyle = `rgba(255, 255, 255, ${flashAlpha.toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }
  }
}
