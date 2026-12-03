/**
 * Prompt-driven procedural 2D illustration & scene renderer for Yamanaka 2D Studio.
 * Replaces static ninja-sprite fallbacks with prompt-matched vector artwork,
 * color palettes, lighting, and distinct per-scene camera framing.
 */

import {
  analyzePromptVisuals,
  resolveShotFraming,
  shouldUseNinjaSpriteStage,
  type PromptVisualPlan,
  type ShotFraming
} from './promptArtAnalyzer.ts';

export {
  analyzePromptVisuals,
  resolveShotFraming,
  shouldUseNinjaSpriteStage,
  type PromptVisualPlan
};

export interface RenderPromptArtOptions {
  prompt: string;
  preset?: string | null;
  modelId?: string | null;
  shotIndex?: number;
  shotName?: string;
  timeSec?: number;
  compact?: boolean;
  sourceImage?: CanvasImageSource | null;
  sourceImageWidth?: number;
  sourceImageHeight?: number;
  sourceImageLabel?: string;
}

function drawStudioBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number, plan: PromptVisualPlan, framing: ShotFraming): void {
  const { palette } = plan;
  const horizonY = h * 0.66;

  const bgGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
  bgGrad.addColorStop(0, palette.bgTop);
  bgGrad.addColorStop(1, palette.bgBottom);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, horizonY);

  const surfGrad = ctx.createLinearGradient(0, horizonY, 0, h);
  surfGrad.addColorStop(0, palette.surfaceTop);
  surfGrad.addColorStop(1, palette.surfaceBottom);
  ctx.fillStyle = surfGrad;
  ctx.fillRect(0, horizonY, w, h - horizonY);

  const keyX = w * framing.lightXRatio;
  const keyGrad = ctx.createRadialGradient(keyX, h * 0.28, w * 0.03, keyX, h * 0.36, w * 0.62);
  keyGrad.addColorStop(0, `rgba(255, 255, 255, ${framing.rimAlpha})`);
  keyGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = keyGrad;
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, horizonY);
  ctx.lineTo(w, horizonY);
  ctx.stroke();
}

function drawStationeryScene(ctx: CanvasRenderingContext2D, w: number, h: number, plan: PromptVisualPlan): void {
  const cx = w * 0.49;
  const cy = h * 0.62;
  const { palette, subjects } = plan;

  if (subjects.hasBook || !subjects.hasPen) {
    ctx.save();
    ctx.translate(cx - w * 0.04, cy);
    ctx.rotate(-0.07);
    const bw = w * 0.44;
    const bh = h * 0.36;

    ctx.fillStyle = palette.shadow;
    ctx.beginPath();
    ctx.roundRect(-bw * 0.5 + 8, -bh * 0.48 + 14, bw + 6, bh + 4, 10);
    ctx.fill();

    ctx.fillStyle = '#334155';
    ctx.beginPath();
    ctx.roundRect(-bw * 0.5, -bh * 0.5, bw, bh, 8);
    ctx.fill();

    const pageW = bw * 0.46;
    const pageH = bh * 0.88;
    const pageGrad = ctx.createLinearGradient(-pageW, 0, pageW, 0);
    pageGrad.addColorStop(0, '#fdfbf7');
    pageGrad.addColorStop(0.47, '#f5efe6');
    pageGrad.addColorStop(0.5, '#d6cfc2');
    pageGrad.addColorStop(0.53, '#f7f2ea');
    pageGrad.addColorStop(1, '#fffdf9');
    ctx.fillStyle = pageGrad;
    ctx.beginPath();
    ctx.roundRect(-pageW, -pageH * 0.5, pageW * 2, pageH, 4);
    ctx.fill();

    ctx.strokeStyle = 'rgba(100, 116, 139, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, -pageH * 0.5);
    ctx.lineTo(0, pageH * 0.5);
    ctx.stroke();

    ctx.fillStyle = palette.primary;
    ctx.beginPath();
    ctx.moveTo(3, pageH * 0.46);
    ctx.lineTo(12, pageH * 0.46);
    ctx.lineTo(12, pageH * 0.64);
    ctx.lineTo(7.5, pageH * 0.58);
    ctx.lineTo(3, pageH * 0.64);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(71, 85, 105, 0.32)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(-pageW * 0.52, -pageH * 0.06, Math.min(pageW, pageH) * 0.22, 0, Math.PI * 2);
    ctx.moveTo(-pageW * 0.82, pageH * 0.24);
    ctx.lineTo(-pageW * 0.22, pageH * 0.24);
    ctx.moveTo(-pageW * 0.78, pageH * 0.33);
    ctx.lineTo(-pageW * 0.32, pageH * 0.33);
    ctx.stroke();

    ctx.strokeStyle = `${palette.primary}66`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pageW * 0.16, -pageH * 0.18);
    ctx.quadraticCurveTo(pageW * 0.48, -pageH * 0.32, pageW * 0.76, -pageH * 0.04);
    ctx.quadraticCurveTo(pageW * 0.54, pageH * 0.18, pageW * 0.22, pageH * 0.1);
    ctx.stroke();
    ctx.restore();
  }

  if (subjects.hasPen || !subjects.hasBook) {
    ctx.save();
    ctx.translate(cx + w * 0.08, cy - h * 0.01);
    ctx.rotate(-0.56);
    const penLen = w * 0.36;
    const penRad = Math.max(5.5, h * 0.032);

    ctx.fillStyle = palette.shadow;
    ctx.beginPath();
    ctx.roundRect(-penLen * 0.5 + 5, penRad * 0.9, penLen * 0.94, penRad * 1.15, penRad);
    ctx.fill();

    ctx.fillStyle = '#cbd5e1';
    ctx.beginPath();
    ctx.moveTo(-penLen * 0.52, 0);
    ctx.lineTo(-penLen * 0.39, -penRad * 0.85);
    ctx.lineTo(-penLen * 0.39, penRad * 0.85);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(-penLen * 0.52, 0, penRad * 0.22, 0, Math.PI * 2);
    ctx.fill();

    const barrelGrad = ctx.createLinearGradient(0, -penRad, 0, penRad);
    barrelGrad.addColorStop(0, palette.accent);
    barrelGrad.addColorStop(0.32, palette.primary);
    barrelGrad.addColorStop(0.85, palette.secondary);
    barrelGrad.addColorStop(1, '#1e293b');
    ctx.fillStyle = barrelGrad;
    ctx.beginPath();
    ctx.roundRect(-penLen * 0.4, -penRad, penLen * 0.86, penRad * 2, penRad);
    ctx.fill();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
    ctx.beginPath();
    ctx.roundRect(-penLen * 0.34, -penRad * 0.68, penLen * 0.72, penRad * 0.34, penRad * 0.2);
    ctx.fill();

    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(-penLen * 0.06, -penRad, penRad * 0.65, penRad * 2);
    ctx.beginPath();
    ctx.roundRect(penLen * 0.04, -penRad * 1.32, penLen * 0.32, penRad * 0.36, 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawDrinkwareScene(ctx: CanvasRenderingContext2D, w: number, h: number, plan: PromptVisualPlan): void {
  const cx = w * 0.5;
  const baseY = h * 0.74;
  const { palette, subjects } = plan;
  const bodyW = w * (subjects.hasBottle ? 0.14 : 0.2);
  const bodyH = h * (subjects.hasBottle ? 0.42 : 0.32);

  ctx.fillStyle = palette.shadow;
  ctx.beginPath();
  ctx.ellipse(cx + 8, baseY + 6, bodyW * 0.68, h * 0.038, 0, 0, Math.PI * 2);
  ctx.fill();

  if (!subjects.hasBottle) {
    ctx.strokeStyle = palette.secondary;
    ctx.lineWidth = Math.max(6, bodyW * 0.11);
    ctx.beginPath();
    ctx.arc(cx + bodyW * 0.48, baseY - bodyH * 0.52, bodyH * 0.28, -Math.PI * 0.48, Math.PI * 0.48);
    ctx.stroke();
  }

  const bodyGrad = ctx.createLinearGradient(cx - bodyW * 0.5, 0, cx + bodyW * 0.5, 0);
  bodyGrad.addColorStop(0, palette.secondary);
  bodyGrad.addColorStop(0.28, palette.primary);
  bodyGrad.addColorStop(0.52, palette.accent);
  bodyGrad.addColorStop(1, palette.secondary);
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.roundRect(cx - bodyW * 0.5, baseY - bodyH, bodyW, bodyH, [12, 12, 18, 18]);
  ctx.fill();

  ctx.fillStyle = palette.highlight;
  ctx.beginPath();
  ctx.ellipse(cx, baseY - bodyH, bodyW * 0.5, h * 0.03, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#3f2e21';
  ctx.beginPath();
  ctx.ellipse(cx, baseY - bodyH + 2, bodyW * 0.42, h * 0.02, 0, 0, Math.PI * 2);
  ctx.fill();

  if (subjects.hasSteam || subjects.hasMug) {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 2;
    for (let i = -1; i <= 1; i += 1) {
      const sx = cx + i * bodyW * 0.18;
      ctx.beginPath();
      ctx.moveTo(sx, baseY - bodyH - 8);
      ctx.bezierCurveTo(sx - 8, baseY - bodyH - 28, sx + 8, baseY - bodyH - 46, sx - 2, baseY - bodyH - 64);
      ctx.stroke();
    }
  }
}

function drawRoomScene(ctx: CanvasRenderingContext2D, w: number, h: number, plan: PromptVisualPlan): void {
  const { palette } = plan;
  const floorY = h * 0.68;

  ctx.fillStyle = palette.bgBottom;
  ctx.fillRect(0, 0, w, floorY);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.08)';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w * 0.18, h * 0.12);
  ctx.lineTo(w * 0.18, floorY);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  const wx = w * 0.56;
  const wy = h * 0.12;
  const ww = w * 0.28;
  const wh = h * 0.36;
  ctx.fillStyle = '#fef9c3';
  ctx.fillRect(wx, wy, ww, wh);
  ctx.strokeStyle = '#78350f';
  ctx.lineWidth = 4;
  ctx.strokeRect(wx, wy, ww, wh);
  ctx.beginPath();
  ctx.moveTo(wx + ww * 0.5, wy);
  ctx.lineTo(wx + ww * 0.5, wy + wh);
  ctx.moveTo(wx, wy + wh * 0.5);
  ctx.lineTo(wx + ww, wy + wh * 0.5);
  ctx.stroke();

  const beamGrad = ctx.createLinearGradient(wx, wy, wx - w * 0.26, h);
  beamGrad.addColorStop(0, 'rgba(254, 249, 195, 0.36)');
  beamGrad.addColorStop(1, 'rgba(254, 249, 195, 0)');
  ctx.fillStyle = beamGrad;
  ctx.beginPath();
  ctx.moveTo(wx, wy + wh);
  ctx.lineTo(wx + ww, wy + wh);
  ctx.lineTo(wx + ww - w * 0.18, h);
  ctx.lineTo(wx - w * 0.28, h);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = palette.primary;
  ctx.fillRect(w * 0.24, h * 0.2, w * 0.18, h * 0.22);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.strokeRect(w * 0.24, h * 0.2, w * 0.18, h * 0.22);

  ctx.fillStyle = '#78350f';
  ctx.fillRect(w * 0.22, floorY - h * 0.12, w * 0.34, h * 0.04);
  ctx.fillRect(w * 0.24, floorY - h * 0.08, w * 0.025, h * 0.16);
  ctx.fillRect(w * 0.51, floorY - h * 0.08, w * 0.025, h * 0.16);
}

function drawLogoScene(ctx: CanvasRenderingContext2D, w: number, h: number, plan: PromptVisualPlan): void {
  const cx = w * 0.5;
  const cy = h * 0.48;
  const r = Math.min(w, h) * 0.28;
  const { palette } = plan;

  ctx.fillStyle = palette.shadow;
  ctx.beginPath();
  ctx.ellipse(cx, cy + r * 1.18, r * 0.85, r * 0.16, 0, 0, Math.PI * 2);
  ctx.fill();

  for (let depth = 8; depth >= 1; depth -= 1) {
    ctx.fillStyle = palette.secondary;
    ctx.beginPath();
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
      const px = cx + Math.cos(a) * r + depth * 1.1;
      const py = cy + Math.sin(a) * r + depth * 1.2;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  }

  const faceGrad = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  faceGrad.addColorStop(0, palette.accent);
  faceGrad.addColorStop(0.45, palette.primary);
  faceGrad.addColorStop(1, palette.secondary);
  ctx.fillStyle = faceGrad;
  ctx.beginPath();
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
    const px = cx + Math.cos(a) * r;
    const py = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = palette.highlight;
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = palette.highlight;
  ctx.font = `800 ${Math.round(r * 0.72)}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(plan.monogram, cx, cy + 2);
}

function drawCharacterScene(ctx: CanvasRenderingContext2D, w: number, h: number, plan: PromptVisualPlan): void {
  const cx = w * 0.5;
  const baseY = h * 0.82;
  const { palette } = plan;

  const aura = ctx.createRadialGradient(cx, h * 0.45, 8, cx, h * 0.45, h * 0.42);
  aura.addColorStop(0, `${palette.accent}88`);
  aura.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = palette.shadow;
  ctx.beginPath();
  ctx.ellipse(cx, baseY + 4, w * 0.14, h * 0.032, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = palette.primary;
  ctx.beginPath();
  ctx.moveTo(cx - w * 0.13, baseY);
  ctx.lineTo(cx - w * 0.09, h * 0.44);
  ctx.lineTo(cx + w * 0.09, h * 0.44);
  ctx.lineTo(cx + w * 0.13, baseY);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = palette.accent;
  ctx.beginPath();
  ctx.roundRect(cx - w * 0.09, h * 0.42, w * 0.18, h * 0.07, 10);
  ctx.fill();

  const headR = h * 0.11;
  ctx.fillStyle = '#fde6d2';
  ctx.beginPath();
  ctx.arc(cx, h * 0.32, headR, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = palette.secondary;
  ctx.beginPath();
  ctx.arc(cx, h * 0.29, headR * 1.08, Math.PI * 0.92, Math.PI * 2.08);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.arc(cx - headR * 0.34, h * 0.33, headR * 0.13, 0, Math.PI * 2);
  ctx.arc(cx + headR * 0.34, h * 0.33, headR * 0.13, 0, Math.PI * 2);
  ctx.fill();
}

function drawLandscapeScene(ctx: CanvasRenderingContext2D, w: number, h: number, plan: PromptVisualPlan): void {
  const { palette, subjects } = plan;
  const horizonY = h * 0.62;

  ctx.fillStyle = subjects.hasNight ? '#e2e8f0' : palette.accent;
  ctx.beginPath();
  ctx.arc(w * 0.72, h * 0.24, Math.min(w, h) * 0.11, 0, Math.PI * 2);
  ctx.fill();

  if (subjects.hasCity) {
    ctx.fillStyle = palette.secondary;
    for (let i = 0; i < 9; i += 1) {
      const bx = (i / 9) * w;
      const bw = w / 9 - 4;
      const bh = h * (0.18 + (((plan.seed + i * 37) % 10) / 36));
      ctx.fillRect(bx, horizonY - bh, bw, bh);
    }
  } else {
    ctx.fillStyle = palette.secondary;
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    ctx.lineTo(w * 0.24, horizonY - h * 0.24);
    ctx.lineTo(w * 0.48, horizonY - h * 0.08);
    ctx.lineTo(w * 0.76, horizonY - h * 0.3);
    ctx.lineTo(w, horizonY - h * 0.12);
    ctx.lineTo(w, horizonY);
    ctx.closePath();
    ctx.fill();
  }

  if (subjects.hasWater) {
    ctx.fillStyle = `${palette.accent}55`;
    for (let i = 0; i < 6; i += 1) {
      const rw = w * (0.24 - i * 0.025);
      ctx.fillRect(w * 0.72 - rw * 0.5, horizonY + 12 + i * 10, rw, 3);
    }
  }
}

function drawSculpturalProductScene(ctx: CanvasRenderingContext2D, w: number, h: number, plan: PromptVisualPlan): void {
  const cx = w * 0.5;
  const cy = h * 0.54;
  const r = Math.min(w, h) * 0.22;
  const { palette } = plan;

  ctx.fillStyle = palette.shadow;
  ctx.beginPath();
  ctx.ellipse(cx, h * 0.76, r * 1.15, h * 0.04, 0, 0, Math.PI * 2);
  ctx.fill();

  const orbGrad = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.1, cx, cy, r * 1.1);
  orbGrad.addColorStop(0, palette.highlight);
  orbGrad.addColorStop(0.35, palette.primary);
  orbGrad.addColorStop(1, palette.secondary);
  ctx.fillStyle = orbGrad;
  ctx.beginPath();
  ctx.roundRect(cx - r, cy - r * 0.85, r * 2, r * 1.7, r * 0.38);
  ctx.fill();

  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawUploadedProductImage(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  plan: PromptVisualPlan,
  img: CanvasImageSource,
  imgW: number,
  imgH: number
): void {
  const safeW = Math.max(1, imgW);
  const safeH = Math.max(1, imgH);
  const maxBoxW = w * 0.72;
  const maxBoxH = h * 0.74;
  const scale = Math.min(maxBoxW / safeW, maxBoxH / safeH);
  const drawW = safeW * scale;
  const drawH = safeH * scale;
  const dx = (w - drawW) * 0.5;
  const dy = (h - drawH) * 0.48;

  // Soft tabletop contact shadow under the staged product frame
  ctx.fillStyle = plan.palette.shadow;
  ctx.beginPath();
  ctx.ellipse(w * 0.5, dy + drawH + 10, drawW * 0.44, Math.max(8, h * 0.032), 0, 0, Math.PI * 2);
  ctx.fill();

  // Crisp studio matte card framing the uploaded product photo
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(dx, dy, drawW, drawH, 12);
  ctx.clip();
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(dx, dy, drawW, drawH, 12);
  ctx.stroke();
}

export function renderPromptArtToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  options: RenderPromptArtOptions
): PromptVisualPlan {
  const plan = analyzePromptVisuals(options.prompt, options.preset);
  const framing = resolveShotFraming(options.shotIndex || 0, options.shotName || '');
  const isEditorial = String(options.modelId || '') === 'konoha-2d-editorial-hd';
  const t = Number(options.timeSec) || 0;
  const motionZoom = framing.zoom * (1 + Math.min(isEditorial ? 0.06 : 0.08, t * (isEditorial ? 0.01 : 0.015)));
  const motionPanX = framing.panX + Math.sin(t * (isEditorial ? 0.65 : 0.9)) * 0.025;
  const motionPanY = framing.panY + Math.cos(t * (isEditorial ? 0.5 : 0.7)) * 0.012;

  ctx.save();
  drawStudioBackdrop(ctx, width, height, plan, isEditorial ? { ...framing, rimAlpha: Math.min(0.65, framing.rimAlpha + 0.14) } : framing);

  ctx.translate(width * 0.5 + width * motionPanX, height * 0.5 + height * motionPanY);
  ctx.rotate(framing.tiltRad);
  ctx.scale(motionZoom, motionZoom);
  ctx.translate(-width * 0.5, -height * 0.5);

  if (options.sourceImage && (options.sourceImageWidth || 0) > 0 && (options.sourceImageHeight || 0) > 0) {
    drawUploadedProductImage(
      ctx,
      width,
      height,
      plan,
      options.sourceImage,
      options.sourceImageWidth || width,
      options.sourceImageHeight || height
    );
  } else if (plan.category === 'stationery') drawStationeryScene(ctx, width, height, plan);
  else if (plan.category === 'drinkware') drawDrinkwareScene(ctx, width, height, plan);
  else if (plan.category === 'room') drawRoomScene(ctx, width, height, plan);
  else if (plan.category === 'logo') drawLogoScene(ctx, width, height, plan);
  else if (plan.category === 'character') drawCharacterScene(ctx, width, height, plan);
  else if (plan.category === 'landscape') drawLandscapeScene(ctx, width, height, plan);
  else drawSculpturalProductScene(ctx, width, height, plan);

  ctx.restore();
  return plan;
}
