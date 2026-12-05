/**
 * Multi-biome 2D cel-shaded anime backdrop painter for Yamanaka 2D Studio.
 * Selects indoor classroom/study/living-room, rainy urban skyline, river meadow,
 * forest glade, desert dunes, or village bridge scenery based on shot biome,
 * sceneType, lightingPreset, and cameraAngle.
 */
import type { AnimeCameraMotionPlan } from './animeLayeredMotion.ts';
import type { PromptVisualPlan } from './promptArtAnalyzer.ts';
import type { EpisodeFrameState } from './threlteEpisodeDirector.ts';

export function resolveBackdropKind(
  plan: PromptVisualPlan,
  state: EpisodeFrameState
): 'indoor' | 'city' | 'meadow_river' | 'forest' | 'desert' | 'bridge' {
  const biome = String(state.biome || '').toLowerCase();
  if (biome === 'river_meadow' || biome === 'ocean_coast') return 'meadow_river';
  if (biome === 'forest_glade' || biome === 'snow_peaks') return 'forest';
  if (biome === 'desert_dunes') return 'desert';
  if (biome === 'sky_tower' || biome === 'space_cosmos') return 'city';
  if (biome === 'study_room' || biome === 'indoor_hall') return 'indoor';
  if (biome === 'village_bridge') return 'bridge';

  const ctx = `${biome} ${state.sceneType || ''} ${plan.prompt || ''}`.toLowerCase();
  const hasOutdoorWaterOrNature = /(river|stream|brook|pond|lake|waterfall|ocean|sea|beach|meadow|forest|woods|glade|desert|mountain|sungai|outdoor)/.test(ctx) || plan.subjects.hasWater;
  if (hasOutdoorWaterOrNature) {
    if (/(desert|dune|sand|oasis|canyon)/.test(ctx)) return 'desert';
    if (/(river|stream|brook|pond|lake|waterfall|meadow|ocean|sea|beach|sungai|water|duck|duckling)/.test(ctx) || plan.subjects.hasWater) {
      return 'meadow_river';
    }
    if (/(forest|glade|woods|bamboo|tree)/.test(ctx)) return 'forest';
  }
  if (/(study_room|indoor|classroom|school|living\s*room|kitchen|office|library|cafe|desk|bedroom|apartment|chalet|lecture|lesson)/.test(ctx)) {
    return 'indoor';
  }
  if (/(sky_tower|city|rooftop|urban|street|alley|cyber|neon|station|train|space|cosmos)/.test(ctx) || plan.subjects.hasCity) {
    return 'city';
  }
  if (/(desert|dune|sand|oasis|canyon)/.test(ctx)) {
    return 'desert';
  }
  if (/(forest|glade|woods|bamboo|tree|park)/.test(ctx)) {
    return 'forest';
  }
  if (/(river|meadow|lake|pond|stream|field|garden|beach|water)/.test(ctx) || plan.subjects.hasWater) {
    return 'meadow_river';
  }
  return 'meadow_river';
}

function resolveLightingPalette(
  state: EpisodeFrameState,
  plan: PromptVisualPlan
): { skyTop: string; skyMid: string; skyBot: string; night: boolean; sunset: boolean } {
  const lp = String(state.lightingPreset || '').toLowerCase();
  const isNight = lp === 'cyberpunk' || plan.subjects.hasNight || /\b(night|midnight|moon|noir)\b/i.test(state.actionBeat || '');
  const isSunset = !isNight && (lp === 'sunset' || /\b(sunset|dusk|golden|evening|afternoon|senja|sore)\b/i.test(`${plan.prompt} ${state.shotName || ''}`));
  if (isNight) {
    return { skyTop: '#091128', skyMid: '#162447', skyBot: '#1f3264', night: true, sunset: false };
  }
  if (isSunset) {
    return { skyTop: '#f97316', skyMid: '#fb923c', skyBot: '#fef08a', night: false, sunset: true };
  }
  return { skyTop: '#6cb7f5', skyMid: '#c4e4ff', skyBot: '#fef3c7', night: false, sunset: false };
}

function drawIndoorBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  horizonY: number,
  midX: number,
  skyInfo: { night: boolean; sunset: boolean },
  ctxText: string
): void {
  const isClassroom = /(class|school|educational|lesson|lecture|chalk|board|guru|teacher|murid|siswa)/.test(ctxText);
  const wallGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
  if (skyInfo.night) {
    wallGrad.addColorStop(0, '#1e293b');
    wallGrad.addColorStop(1, '#334155');
  } else if (skyInfo.sunset) {
    wallGrad.addColorStop(0, '#f5d0a9');
    wallGrad.addColorStop(1, '#e7c097');
  } else {
    wallGrad.addColorStop(0, '#f7efe3');
    wallGrad.addColorStop(1, '#eadbc8');
  }
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, w, horizonY);

  // Sunlit window with outside sky view & angled light beam
  const wx = w * 0.64 + midX * 0.35;
  const wy = h * 0.1;
  const ww = w * 0.24;
  const wh = h * 0.36;
  ctx.fillStyle = skyInfo.night ? '#172554' : (skyInfo.sunset ? '#fdba74' : '#bae6fd');
  ctx.fillRect(wx, wy, ww, wh);
  ctx.strokeStyle = '#6b4226';
  ctx.lineWidth = Math.max(3, h * 0.01);
  ctx.strokeRect(wx, wy, ww, wh);
  ctx.beginPath();
  ctx.moveTo(wx + ww * 0.5, wy);
  ctx.lineTo(wx + ww * 0.5, wy + wh);
  ctx.moveTo(wx, wy + wh * 0.5);
  ctx.lineTo(wx + ww, wy + wh * 0.5);
  ctx.stroke();

  if (!skyInfo.night) {
    const beam = ctx.createLinearGradient(wx, wy, wx - w * 0.25, h);
    beam.addColorStop(0, skyInfo.sunset ? 'rgba(253, 186, 116, 0.28)' : 'rgba(254, 249, 195, 0.34)');
    beam.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(wx, wy + wh);
    ctx.lineTo(wx + ww, wy + wh);
    ctx.lineTo(wx + ww - w * 0.18, h);
    ctx.lineTo(wx - w * 0.28, h);
    ctx.closePath();
    ctx.fill();
  }

  // Classroom chalkboard or living-room bookshelf accent
  if (isClassroom) {
    const bx = w * 0.1 + midX * 0.3;
    const by = h * 0.12;
    const bw = w * 0.42;
    const bh = h * 0.3;
    ctx.fillStyle = '#14532d';
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = '#78350f';
    ctx.lineWidth = 4;
    ctx.strokeRect(bx, by, bw, bh);
    ctx.strokeStyle = 'rgba(241, 245, 249, 0.45)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(bx + bw * 0.12, by + bh * 0.32);
    ctx.lineTo(bx + bw * 0.52, by + bh * 0.32);
    ctx.moveTo(bx + bw * 0.12, by + bh * 0.54);
    ctx.lineTo(bx + bw * 0.72, by + bh * 0.54);
    ctx.stroke();
  } else {
    const sx = w * 0.1 + midX * 0.3;
    const sw = w * 0.22;
    const sy = h * 0.16;
    const sh = horizonY - sy;
    ctx.fillStyle = '#854d27';
    ctx.fillRect(sx, sy, sw, sh);
    ctx.strokeStyle = '#451a03';
    ctx.lineWidth = 2;
    ctx.strokeRect(sx, sy, sw, sh);
    for (let row = 1; row <= 3; row += 1) {
      const ry = sy + (sh * row) / 4;
      ctx.fillStyle = '#5c341d';
      ctx.fillRect(sx, ry, sw, 4);
      ctx.fillStyle = row % 2 === 0 ? '#2563eb' : '#d97706';
      ctx.fillRect(sx + 8, ry - 16, 10, 16);
      ctx.fillStyle = '#16a34a';
      ctx.fillRect(sx + 21, ry - 13, 9, 13);
    }
  }

  // Timber floor plane
  const floorGrad = ctx.createLinearGradient(0, horizonY, 0, h);
  floorGrad.addColorStop(0, skyInfo.night ? '#2c1e16' : '#b88456');
  floorGrad.addColorStop(1, skyInfo.night ? '#1a110d' : '#7c4d2b');
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, horizonY, w, h - horizonY);
  ctx.strokeStyle = 'rgba(67, 38, 17, 0.28)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, horizonY);
  ctx.lineTo(w, horizonY);
  ctx.stroke();
}

/**
 * Draws a shot-matched cel-shaded anime backdrop driven by biome, sceneType,
 * lightingPreset, cameraAngle, and parallax camera motion.
 */
export function drawAnimeSceneBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  plan: PromptVisualPlan,
  state: EpisodeFrameState,
  t: number,
  motionPlan?: AnimeCameraMotionPlan
): void {
  const angleStr = String(state.cameraAngle || '').toLowerCase();
  const horizonBase = angleStr.includes('low') ? 0.74 : (angleStr.includes('high') ? 0.56 : 0.67);
  const horizonY = h * horizonBase;
  const bgX = motionPlan?.layers.bg.offsetX || 0;
  const midX = motionPlan?.layers.mid.offsetX || 0;
  const fgX = motionPlan?.layers.fg.offsetX || 0;
  const kind = resolveBackdropKind(plan, state);
  const sky = resolveLightingPalette(state, plan);

  if (kind === 'indoor') {
    drawIndoorBackdrop(ctx, w, h, horizonY, midX, sky, `${state.biome || ''} ${state.sceneType || ''} ${plan.prompt}`);
    return;
  }

  // Outdoor sky gradient
  const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
  skyGrad.addColorStop(0, sky.skyTop);
  skyGrad.addColorStop(0.62, sky.skyMid);
  skyGrad.addColorStop(1, sky.skyBot);
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, w, horizonY + 8);

  // Sun / moon glow
  const sunX = w * 0.76 + bgX * 0.35;
  const sunY = h * (sky.sunset ? 0.32 : 0.21);
  const sunGlow = ctx.createRadialGradient(sunX, sunY, w * 0.02, sunX, sunY, w * 0.2);
  sunGlow.addColorStop(0, sky.night ? 'rgba(226, 232, 240, 0.92)' : 'rgba(254, 240, 138, 0.94)');
  sunGlow.addColorStop(0.35, sky.night ? 'rgba(147, 197, 253, 0.25)' : 'rgba(253, 186, 116, 0.34)');
  sunGlow.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sunGlow;
  ctx.beginPath();
  ctx.arc(sunX, sunY, w * 0.2, 0, Math.PI * 2);
  ctx.fill();

  // Drifting clouds
  ctx.fillStyle = sky.night ? 'rgba(148, 163, 184, 0.2)' : 'rgba(255, 255, 255, 0.8)';
  for (let i = 0; i < 3; i += 1) {
    const cx = ((w * (0.16 + i * 0.35) + t * (9 + i * 3) + bgX * 0.45) % (w * 1.24)) - w * 0.12;
    const cy = h * (0.15 + (i % 2) * 0.08);
    ctx.beginPath();
    ctx.arc(cx, cy, w * 0.046, 0, Math.PI * 2);
    ctx.arc(cx + w * 0.044, cy - h * 0.016, w * 0.054, 0, Math.PI * 2);
    ctx.arc(cx + w * 0.092, cy + h * 0.005, w * 0.04, 0, Math.PI * 2);
    ctx.fill();
  }

  // Midground silhouettes tailored to biome
  ctx.save();
  ctx.translate(midX * 0.5, 0);
  if (kind === 'city') {
    for (let i = -1; i < 10; i += 1) {
      const bx = (i / 9) * w;
      const bw = w / 9 - 4;
      const bh = h * (0.18 + (((plan.seed + Math.abs(i) * 37) % 10) / 36));
      ctx.fillStyle = sky.night ? '#1e293b' : '#475569';
      ctx.fillRect(bx, horizonY - bh, bw, bh);
      ctx.fillStyle = i % 2 === 0 ? '#fde047' : '#38bdf8';
      ctx.fillRect(bx + bw * 0.25, horizonY - bh * 0.7, bw * 0.18, bh * 0.1);
      ctx.fillRect(bx + bw * 0.58, horizonY - bh * 0.45, bw * 0.18, bh * 0.1);
    }
  } else {
    ctx.fillStyle = sky.night ? '#1e293b' : (kind === 'desert' ? '#d97706' : '#7ea2c9');
    ctx.beginPath();
    ctx.moveTo(-w * 0.2, horizonY);
    ctx.lineTo(w * 0.12, horizonY - h * 0.18);
    ctx.lineTo(w * 0.34, horizonY - h * 0.09);
    ctx.lineTo(w * 0.58, horizonY - h * 0.22);
    ctx.lineTo(w * 0.84, horizonY - h * 0.11);
    ctx.lineTo(w * 1.2, horizonY);
    ctx.closePath();
    ctx.fill();

    if (kind === 'bridge') {
      const railY = horizonY - h * 0.035;
      ctx.strokeStyle = sky.night ? '#0f172a' : '#7c4a2d';
      ctx.lineWidth = Math.max(2, h * 0.009);
      ctx.beginPath();
      ctx.moveTo(-w * 0.1, railY);
      ctx.lineTo(w * 1.1, railY);
      ctx.moveTo(-w * 0.1, railY + h * 0.025);
      ctx.lineTo(w * 1.1, railY + h * 0.025);
      ctx.stroke();
      for (let p = -1; p <= 8; p += 1) {
        ctx.fillStyle = sky.night ? '#1e293b' : '#5c341d';
        ctx.fillRect(p * (w * 0.14) - 3, railY - 4, 6, h * 0.06);
      }
    } else if (kind === 'forest') {
      for (let tr = -1; tr <= 9; tr += 1) {
        const tx = tr * (w * 0.12);
        const th = h * (0.14 + (tr % 3) * 0.04);
        ctx.fillStyle = sky.night ? '#0f2922' : '#2f6e31';
        ctx.beginPath();
        ctx.moveTo(tx, horizonY - th);
        ctx.lineTo(tx - w * 0.055, horizonY);
        ctx.lineTo(tx + w * 0.055, horizonY);
        ctx.closePath();
        ctx.fill();
      }
    }
  }
  ctx.restore();

  // Foreground ground / water plane
  const groundGrad = ctx.createLinearGradient(0, horizonY - 4, 0, h);
  if (kind === 'city') {
    groundGrad.addColorStop(0, sky.night ? '#1e293b' : '#64748b');
    groundGrad.addColorStop(1, sky.night ? '#090d16' : '#334155');
  } else if (kind === 'desert') {
    groundGrad.addColorStop(0, '#f59e0b');
    groundGrad.addColorStop(1, '#92400e');
  } else if (sky.night) {
    groundGrad.addColorStop(0, '#14332a');
    groundGrad.addColorStop(1, '#091916');
  } else {
    groundGrad.addColorStop(0, '#74b843');
    groundGrad.addColorStop(0.35, '#4d9430');
    groundGrad.addColorStop(1, '#2b611d');
  }
  ctx.fillStyle = groundGrad;
  ctx.beginPath();
  ctx.moveTo(0, horizonY);
  ctx.quadraticCurveTo(w * 0.5, horizonY - h * 0.03, w, horizonY);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  if (kind === 'meadow_river') {
    ctx.fillStyle = sky.night ? 'rgba(56, 189, 248, 0.25)' : 'rgba(125, 211, 252, 0.52)';
    ctx.beginPath();
    ctx.moveTo(w * 0.58, horizonY);
    ctx.quadraticCurveTo(w * 0.72, h * 0.82, w * 0.96, h);
    ctx.lineTo(w * 0.64, h);
    ctx.quadraticCurveTo(w * 0.62, h * 0.82, w * 0.52, horizonY);
    ctx.closePath();
    ctx.fill();
  }

  if (kind !== 'city' && kind !== 'desert') {
    ctx.save();
    ctx.translate(fgX * 0.8, 0);
    ctx.strokeStyle = sky.night ? '#0f2922' : '#336b1e';
    ctx.lineWidth = 2;
    for (let g = -2; g < 26; g += 1) {
      const gx = (g / 24) * w;
      const sway = Math.sin(t * 2.1 + g * 0.7) * 6;
      const bladeH = h * (0.04 + (g % 3) * 0.015);
      ctx.beginPath();
      ctx.moveTo(gx, h + 2);
      ctx.quadraticCurveTo(gx + sway * 0.5, h - bladeH * 0.6, gx + sway, h - bladeH);
      ctx.stroke();
    }
    ctx.restore();
  }
}
