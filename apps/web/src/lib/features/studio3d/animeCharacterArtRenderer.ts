/**
 * Articulated cel-shaded 2D anime character and scene renderer (Naruto / DBZ style)
 * for Yamanaka 2D Studio Canvas playback and Storyboard previews.
 * Zero rectangular bounding boxes or primitive circle-on-trapezoid placeholders.
 */
import type { AnimeCameraMotionPlan } from './animeLayeredMotion.ts';
import type { PromptVisualPlan } from './promptArtAnalyzer.ts';
import type { EpisodeFrameState } from './threlteEpisodeDirector.ts';

export interface AnimeCastActorSpec {
  id: string;
  name: string;
  role: string;
  hairBase: string;
  hairHighlight: string;
  skinBase: string;
  skinShadow: string;
  eyeColor: string;
  outfitMain: string;
  outfitShadow: string;
  innerShirt: string;
  accent: string;
  heightScale: number;
  xRatio: number;
  facing: 1 | -1;
  spikyHair: boolean;
  hasScarf: boolean;
  pose: 'stand' | 'walk' | 'run' | 'dash' | 'combat' | 'jump' | 'wave';
}

const INK = '#1a1a2e';

const MULTILINGUAL_DUO_RE = /\b(kakak\s+beradik|beradik|kakak|adik|saudara|bersaudara|siblings?|brothers?|sisters?|twins?|duo|pair|couple|friends|sahabat|teman|versus|vs\.?|and|dan|with)\b/i;

function normalizePoseHint(rawPose: string, shotIndex: number, actorIndex: number, isAction: boolean): AnimeCastActorSpec['pose'] {
  const clean = rawPose.trim().toLowerCase();
  if (clean.includes('combat') || clean.includes('fight') || clean.includes('attack')) return 'combat';
  if (clean.includes('dash')) return 'dash';
  if (clean.includes('run') || clean.includes('sprint')) return 'run';
  if (clean.includes('jump') || clean.includes('leap')) return 'jump';
  if (clean.includes('walk')) return 'walk';
  if (clean.includes('wave') || clean.includes('greet')) return 'wave';
  if (isAction) {
    if (shotIndex === 1) return 'dash';
    if (shotIndex === 2) return 'combat';
    if (shotIndex >= 3) return 'jump';
    return 'walk';
  }
  if (shotIndex === 1) return actorIndex === 1 ? 'wave' : 'stand';
  if (shotIndex === 2) return 'walk';
  return actorIndex === 0 ? 'stand' : 'wave';
}

function isSiblingPrompt(lower: string): boolean {
  return /\b(kakak|beradik|adik|saudara|bersaudara|siblings?|brothers?|sisters?)\b/i.test(lower);
}

/**
 * Derives expressive 2D anime cast profiles from prompt text, optional StorySpecV4 characters,
 * shot index, and active motion cues. Ensures human prompts like "Kakak Beradik" receive
 * two distinct proportioned anime characters with prompt-matched names and roles.
 */
export function resolvePromptAnimeCast(
  prompt: string,
  specCharacters?: ReadonlyArray<Record<string, unknown> | string>,
  shotIndex = 0,
  activeMotion = '',
  sceneType = 'dialogue'
): AnimeCastActorSpec[] {
  const lower = prompt.toLowerCase();
  const isAction = /(action|combat|chase|fight|duel|clash)/i.test(`${lower} ${sceneType} ${activeMotion}`);
  const siblingHint = isSiblingPrompt(lower);
  const rawChars = Array.isArray(specCharacters) ? specCharacters : [];
  const wantsDuo = rawChars.length >= 2 || MULTILINGUAL_DUO_RE.test(lower);

  const primaryObj = typeof rawChars[0] === 'object' && rawChars[0] !== null ? (rawChars[0] as Record<string, unknown>) : {};
  const secondaryObj = typeof rawChars[1] === 'object' && rawChars[1] !== null ? (rawChars[1] as Record<string, unknown>) : {};

  const defaultLeadName = siblingHint ? 'Kakak' : 'Hero';
  const defaultPartnerName = siblingHint ? 'Adik' : 'Partner';
  const rawLeadName = typeof rawChars[0] === 'string' ? rawChars[0] : String(primaryObj.name || '').trim();
  const rawPartnerName = typeof rawChars[1] === 'string' ? rawChars[1] : String(secondaryObj.name || '').trim();

  const leadName = rawLeadName && !/^(?:aoi|shinobi lead|01_)/i.test(rawLeadName) ? rawLeadName : defaultLeadName;
  const partnerName = rawPartnerName && !/^(?:ren|challenger|02_)/i.test(rawPartnerName) ? rawPartnerName : defaultPartnerName;

  const leadPose = normalizePoseHint(activeMotion || String(primaryObj.pose || ''), shotIndex, 0, isAction);
  const partnerPose = normalizePoseHint(activeMotion || String(secondaryObj.pose || ''), shotIndex, 1, isAction);

  const lead: AnimeCastActorSpec = {
    id: String(primaryObj.id || '01_lead'),
    name: leadName,
    role: String(primaryObj.role || (siblingHint ? 'older_sibling' : 'protagonist')),
    hairBase: String(primaryObj.hairColor || '#1e2749'),
    hairHighlight: '#4a66a8',
    skinBase: '#fdd7bc',
    skinShadow: '#ebae8a',
    eyeColor: '#d97706',
    outfitMain: String(primaryObj.outfitColor || '#1d4ed8'),
    outfitShadow: '#1e3a8a',
    innerShirt: '#f8fafc',
    accent: String(primaryObj.accentColor || '#f97316'),
    heightScale: Number(primaryObj.heightScale) > 0 ? Number(primaryObj.heightScale) : 1.0,
    xRatio: wantsDuo ? (shotIndex === 2 ? 0.36 : 0.4) : 0.5,
    facing: 1,
    spikyHair: true,
    hasScarf: true,
    pose: leadPose
  };

  if (!wantsDuo) return [lead];

  const partner: AnimeCastActorSpec = {
    id: String(secondaryObj.id || '02_partner'),
    name: partnerName,
    role: String(secondaryObj.role || (siblingHint ? 'younger_sibling' : 'companion')),
    hairBase: String(secondaryObj.hairColor || '#4a1d1f'),
    hairHighlight: '#8c3b3d',
    skinBase: '#fde0c8',
    skinShadow: '#ebb795',
    eyeColor: '#0284c7',
    outfitMain: String(secondaryObj.outfitColor || '#dc2626'),
    outfitShadow: '#991b1b',
    innerShirt: '#fef3c7',
    accent: String(secondaryObj.accentColor || '#38bdf8'),
    heightScale: Number(secondaryObj.heightScale) > 0 ? Number(secondaryObj.heightScale) : (siblingHint ? 0.84 : 0.96),
    xRatio: shotIndex === 2 ? 0.64 : 0.61,
    facing: -1,
    spikyHair: !siblingHint || isAction,
    hasScarf: isAction,
    pose: partnerPose
  };

  return [lead, partner];
}

function drawAnimeMountainAndBridgeBg(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  plan: PromptVisualPlan,
  t: number,
  motionPlan?: AnimeCameraMotionPlan
): void {
  const { palette, subjects } = plan;
  const horizonY = h * 0.67;
  const bgX = motionPlan?.layers.bg.offsetX || 0;
  const midX = motionPlan?.layers.mid.offsetX || 0;
  const fgX = motionPlan?.layers.fg.offsetX || 0;

  // Cel sky gradient (warm daylight anime blue or dramatic dusk)
  const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
  if (subjects.hasNight) {
    skyGrad.addColorStop(0, '#091128');
    skyGrad.addColorStop(1, '#1d2d5c');
  } else {
    skyGrad.addColorStop(0, '#7cc0f8');
    skyGrad.addColorStop(0.62, '#c8e6ff');
    skyGrad.addColorStop(1, '#fef3c7');
  }
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, w, horizonY + 8);

  // Gleaming anime sun / moon with soft atmosphere bloom
  const sunX = w * 0.78 + bgX * 0.35;
  const sunY = h * 0.21;
  const sunGlow = ctx.createRadialGradient(sunX, sunY, w * 0.02, sunX, sunY, w * 0.19);
  sunGlow.addColorStop(0, subjects.hasNight ? 'rgba(226, 232, 240, 0.92)' : 'rgba(254, 240, 138, 0.92)');
  sunGlow.addColorStop(0.35, subjects.hasNight ? 'rgba(147, 197, 253, 0.25)' : 'rgba(253, 186, 116, 0.32)');
  sunGlow.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = sunGlow;
  ctx.beginPath();
  ctx.arc(sunX, sunY, w * 0.19, 0, Math.PI * 2);
  ctx.fill();

  // Cel-shaded drifting anime cumulus clouds (bg parallax)
  ctx.fillStyle = subjects.hasNight ? 'rgba(148, 163, 184, 0.2)' : 'rgba(255, 255, 255, 0.84)';
  for (let i = 0; i < 3; i += 1) {
    const cx = ((w * (0.16 + i * 0.35) + t * (9 + i * 3) + bgX * 0.45) % (w * 1.24)) - w * 0.12;
    const cy = h * (0.15 + (i % 2) * 0.08);
    ctx.beginPath();
    ctx.arc(cx, cy, w * 0.048, 0, Math.PI * 2);
    ctx.arc(cx + w * 0.045, cy - h * 0.018, w * 0.056, 0, Math.PI * 2);
    ctx.arc(cx + w * 0.095, cy + h * 0.005, w * 0.042, 0, Math.PI * 2);
    ctx.fill();
  }

  // Tier 2: Distant layered anime mountains & treeline silhouettes (0.45x parallax)
  ctx.save();
  ctx.translate(midX * 0.5, 0);
  ctx.fillStyle = subjects.hasNight ? '#1e293b' : '#7ea2c9';
  ctx.beginPath();
  ctx.moveTo(-w * 0.2, horizonY);
  ctx.lineTo(w * 0.1, horizonY - h * 0.18);
  ctx.lineTo(w * 0.32, horizonY - h * 0.09);
  ctx.lineTo(w * 0.56, horizonY - h * 0.23);
  ctx.lineTo(w * 0.8, horizonY - h * 0.11);
  ctx.lineTo(w * 1.15, horizonY - h * 0.19);
  ctx.lineTo(w * 1.2, horizonY);
  ctx.closePath();
  ctx.fill();

  // Midground cedar bridge railing / village silhouettes
  const railY = horizonY - h * 0.035;
  ctx.strokeStyle = subjects.hasNight ? '#0f172a' : '#7c4a2d';
  ctx.lineWidth = Math.max(2, h * 0.009);
  ctx.beginPath();
  ctx.moveTo(-w * 0.1, railY);
  ctx.lineTo(w * 1.1, railY);
  ctx.moveTo(-w * 0.1, railY + h * 0.025);
  ctx.lineTo(w * 1.1, railY + h * 0.025);
  ctx.stroke();
  for (let p = -1; p <= 8; p += 1) {
    const px = p * (w * 0.14);
    ctx.fillStyle = subjects.hasNight ? '#1e293b' : '#5c341d';
    ctx.fillRect(px - 3, railY - 4, 6, h * 0.06);
  }
  ctx.restore();

  // Grass meadow plane with sunlit highlight band
  const groundGrad = ctx.createLinearGradient(0, horizonY - 4, 0, h);
  if (subjects.hasNight) {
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
  ctx.quadraticCurveTo(w * 0.5, horizonY - h * 0.04, w, horizonY);
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fill();

  // Foreground swaying grass blades (1.4x parallax)
  ctx.save();
  ctx.translate(fgX * 0.8, 0);
  ctx.strokeStyle = subjects.hasNight ? '#0f2922' : '#336b1e';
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
  void palette;
}

function drawInkCapsuleLimb(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  thickness: number,
  fill: string
): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = INK;
  ctx.lineWidth = thickness + 3.2;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.strokeStyle = fill;
  ctx.lineWidth = thickness;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function drawAnimeEye(
  ctx: CanvasRenderingContext2D,
  ex: number,
  ey: number,
  ew: number,
  eh: number,
  irisColor: string,
  blink: boolean,
  facing: 1 | -1
): void {
  if (blink) {
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(ex - ew * 0.9, ey);
    ctx.quadraticCurveTo(ex, ey + eh * 0.45, ex + ew * 0.9, ey);
    ctx.stroke();
    return;
  }

  // Sclera & sharp cel eye cutout
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.ellipse(ex, ey, ew * 0.9, eh * 0.85, 0, 0, Math.PI * 2);
  ctx.fill();

  // Colored anime iris with upper shadow half
  const irisX = ex + facing * ew * 0.12;
  ctx.fillStyle = irisColor;
  ctx.beginPath();
  ctx.ellipse(irisX, ey + eh * 0.05, ew * 0.58, eh * 0.72, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = 'rgba(15, 23, 42, 0.36)';
  ctx.beginPath();
  ctx.ellipse(irisX, ey - eh * 0.22, ew * 0.54, eh * 0.34, 0, Math.PI, Math.PI * 2);
  ctx.fill();

  // Deep pupil
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.ellipse(irisX, ey + eh * 0.04, ew * 0.26, eh * 0.36, 0, 0, Math.PI * 2);
  ctx.fill();

  // Dual anime specular highlights
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(irisX - ew * 0.24, ey - eh * 0.28, Math.max(1.5, ew * 0.2), 0, Math.PI * 2);
  ctx.arc(irisX + ew * 0.22, ey + eh * 0.3, Math.max(1.0, ew * 0.11), 0, Math.PI * 2);
  ctx.fill();

  // Thick upper anime lash wing + subtle lower lash
  ctx.strokeStyle = INK;
  ctx.lineWidth = Math.max(2.0, eh * 0.34);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(ex - ew * 1.02, ey - eh * 0.12);
  ctx.quadraticCurveTo(ex, ey - eh * 1.05, ex + ew * 1.05, ey - eh * 0.28);
  ctx.stroke();
}

/**
 * Draws an articulated 2D cel-shaded anime character with ink outlines, flowing hair/scarf,
 * expressive anime eyes, anatomically jointed torso/arms/legs, and dynamic pose motion.
 */
function drawCelShadedAnimeCharacter(
  ctx: CanvasRenderingContext2D,
  baseX: number,
  feetY: number,
  unitH: number,
  actor: AnimeCastActorSpec,
  t: number
): void {
  const s = unitH * actor.heightScale;
  const isRun = actor.pose === 'run' || actor.pose === 'dash' || actor.pose === 'combat';
  const isWalk = actor.pose === 'walk';
  const strideFreq = isRun ? 7.5 : isWalk ? 4.2 : 2.2;
  const bobY = isRun ? Math.abs(Math.sin(t * strideFreq)) * s * 0.045 : Math.sin(t * 2.4 + actor.xRatio * 5) * s * 0.015;
  const leanRad = actor.pose === 'dash' ? 0.22 * actor.facing : (actor.pose === 'combat' ? 0.14 * actor.facing : 0);
  const legSwing = isRun ? Math.sin(t * strideFreq) * s * 0.13 : isWalk ? Math.sin(t * strideFreq) * s * 0.07 : s * 0.035;
  const blinkU = ((t + actor.xRatio * 2.7) % 4.4);
  const blink = blinkU > 4.22;

  ctx.save();
  // Ground shadow
  ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
  ctx.beginPath();
  ctx.ellipse(baseX, feetY + s * 0.015, s * 0.14, s * 0.03, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.translate(baseX, feetY - bobY);
  ctx.rotate(leanRad);

  const hipY = -s * 0.37;
  const shoulderY = -s * 0.65;
  const headCenterY = -s * 0.81;
  const headW = s * 0.115;
  const headH = s * 0.132;
  const dir = actor.facing;

  // Flowing anime scarf / haori tails animated behind torso
  if (actor.hasScarf) {
    const tailFlutter = Math.sin(t * (isRun ? 9 : 4.2) + actor.xRatio * 4) * s * 0.06;
    ctx.fillStyle = actor.accent;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-dir * s * 0.04, shoulderY + s * 0.02);
    ctx.quadraticCurveTo(-dir * s * 0.19, shoulderY + s * 0.07 + tailFlutter, -dir * s * 0.28, shoulderY + s * 0.2 + tailFlutter);
    ctx.lineTo(-dir * s * 0.2, shoulderY + s * 0.24 + tailFlutter * 0.6);
    ctx.quadraticCurveTo(-dir * s * 0.1, shoulderY + s * 0.12, 0, shoulderY + s * 0.06);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Articulated legs + cel-shaded shin wraps & anime sandals/boots
  const legW = s * 0.056;
  drawInkCapsuleLimb(ctx, -s * 0.045, hipY, -s * 0.055 - legSwing * 0.5, -s * 0.18, legW, '#1e293b');
  drawInkCapsuleLimb(ctx, -s * 0.055 - legSwing * 0.5, -s * 0.18, -s * 0.065 - legSwing, -s * 0.025, legW * 0.82, '#0f172a');
  drawInkCapsuleLimb(ctx, s * 0.045, hipY, s * 0.055 + legSwing * 0.5, -s * 0.18, legW, '#334155');
  drawInkCapsuleLimb(ctx, s * 0.055 + legSwing * 0.5, -s * 0.18, s * 0.065 + legSwing, -s * 0.025, legW * 0.82, '#1e293b');

  // Back arm
  const backArmX = -dir * s * 0.11;
  const armW = s * 0.044;
  const backHandY = actor.pose === 'combat' ? shoulderY + s * 0.14 : shoulderY + s * 0.24 - legSwing * 0.4;
  drawInkCapsuleLimb(ctx, backArmX * 0.7, shoulderY + s * 0.02, backArmX * 1.15, shoulderY + s * 0.13, armW, actor.outfitShadow);
  drawInkCapsuleLimb(ctx, backArmX * 1.15, shoulderY + s * 0.13, backArmX * 1.25 - legSwing * 0.25, backHandY, armW * 0.85, actor.skinShadow);

  // Tapered cel-shaded shonen jacket & inner shirt (layered lapels, belt & folds)
  ctx.fillStyle = actor.innerShirt;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(-s * 0.105, shoulderY);
  ctx.lineTo(s * 0.105, shoulderY);
  ctx.lineTo(s * 0.082, hipY + s * 0.02);
  ctx.lineTo(-s * 0.082, hipY + s * 0.02);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Open anime jacket lapels with 2-tone cel shadow fold
  ctx.fillStyle = actor.outfitMain;
  ctx.beginPath();
  ctx.moveTo(-s * 0.11, shoulderY);
  ctx.lineTo(-s * 0.032, shoulderY);
  ctx.lineTo(-s * 0.025, hipY + s * 0.05);
  ctx.lineTo(-s * 0.1, hipY + s * 0.04);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = actor.outfitShadow;
  ctx.beginPath();
  ctx.moveTo(s * 0.11, shoulderY);
  ctx.lineTo(s * 0.032, shoulderY);
  ctx.lineTo(s * 0.025, hipY + s * 0.05);
  ctx.lineTo(s * 0.1, hipY + s * 0.04);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // High anime collar & waist sash
  ctx.fillStyle = actor.accent;
  ctx.fillRect(-s * 0.086, hipY - s * 0.02, s * 0.172, s * 0.036);
  ctx.strokeRect(-s * 0.086, hipY - s * 0.02, s * 0.172, s * 0.036);

  // Anatomical neck + jawline shadow
  drawInkCapsuleLimb(ctx, 0, shoulderY + s * 0.01, 0, headCenterY + headH * 0.72, s * 0.046, actor.skinBase);

  // Back spiky/layered hair silhouette behind face & ears
  ctx.fillStyle = actor.hairBase;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(0, headCenterY - headH * 0.08, headW * 1.24, Math.PI * 0.78, Math.PI * 2.22);
  ctx.lineTo(headW * 1.4, headCenterY + headH * 0.35);
  ctx.lineTo(headW * 0.9, headCenterY + headH * 0.58);
  ctx.lineTo(-headW * 0.9, headCenterY + headH * 0.58);
  ctx.lineTo(-headW * 1.4, headCenterY + headH * 0.35);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Chiseled anime jawline contour
  ctx.fillStyle = actor.skinBase;
  ctx.beginPath();
  ctx.moveTo(-headW * 0.92, headCenterY - headH * 0.25);
  ctx.quadraticCurveTo(-headW * 0.98, headCenterY + headH * 0.38, -headW * 0.55, headCenterY + headH * 0.78);
  ctx.lineTo(dir * headW * 0.06, headCenterY + headH * 1.02);
  ctx.lineTo(headW * 0.62, headCenterY + headH * 0.78);
  ctx.quadraticCurveTo(headW * 0.98, headCenterY + headH * 0.38, headW * 0.92, headCenterY - headH * 0.25);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Cheekbone cel-shading highlight crescent
  ctx.fillStyle = actor.skinShadow;
  ctx.beginPath();
  ctx.moveTo(-headW * 0.84, headCenterY + headH * 0.25);
  ctx.lineTo(-headW * 0.52, headCenterY + headH * 0.74);
  ctx.lineTo(dir * headW * 0.06, headCenterY + headH * 0.96);
  ctx.lineTo(-headW * 0.35, headCenterY + headH * 0.64);
  ctx.closePath();
  ctx.fill();

  // Expressive Naruto/DBZ anime eyes + angled brows + nose + mouth
  const eyeOffsetX = headW * 0.42;
  const eyeY = headCenterY + headH * 0.14;
  drawAnimeEye(ctx, dir * headW * 0.08 - eyeOffsetX, eyeY, headW * 0.28, headH * 0.22, actor.eyeColor, blink, dir);
  drawAnimeEye(ctx, dir * headW * 0.08 + eyeOffsetX, eyeY, headW * 0.28, headH * 0.22, actor.eyeColor, blink, dir);

  // Expressive anime brows
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.moveTo(dir * headW * 0.08 - eyeOffsetX - headW * 0.24, eyeY - headH * 0.32);
  ctx.lineTo(dir * headW * 0.08 - eyeOffsetX + headW * 0.2, eyeY - headH * (isRun ? 0.2 : 0.38));
  ctx.moveTo(dir * headW * 0.08 + eyeOffsetX - headW * 0.2, eyeY - headH * (isRun ? 0.2 : 0.38));
  ctx.lineTo(dir * headW * 0.08 + eyeOffsetX + headW * 0.24, eyeY - headH * 0.32);
  ctx.stroke();

  // Crisp nose flick & anime smile/grit mouth
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(dir * headW * 0.12, headCenterY + headH * 0.36);
  ctx.lineTo(dir * headW * 0.18, headCenterY + headH * 0.48);
  ctx.moveTo(-headW * 0.22, headCenterY + headH * 0.68);
  ctx.quadraticCurveTo(dir * headW * 0.06, headCenterY + headH * (isRun ? 0.65 : 0.78), headW * 0.24, headCenterY + headH * 0.66);
  ctx.stroke();

  // Layered spiky anime front hair & forehead bangs + cel specular ribbon
  ctx.fillStyle = actor.hairBase;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.3;
  ctx.beginPath();
  ctx.moveTo(-headW * 1.08, headCenterY - headH * 0.05);
  ctx.lineTo(-headW * 1.48, headCenterY - headH * 0.56);
  ctx.lineTo(-headW * 0.92, headCenterY - headH * 0.72);
  ctx.lineTo(-headW * 0.96, headCenterY - headH * (actor.spikyHair ? 1.38 : 1.08));
  ctx.lineTo(-headW * 0.28, headCenterY - headH * 0.98);
  ctx.lineTo(headW * 0.12, headCenterY - headH * (actor.spikyHair ? 1.46 : 1.15));
  ctx.lineTo(headW * 0.58, headCenterY - headH * 0.95);
  ctx.lineTo(headW * 1.24, headCenterY - headH * 1.24);
  ctx.lineTo(headW * 1.08, headCenterY - headH * 0.58);
  ctx.lineTo(headW * 1.46, headCenterY - headH * 0.34);
  ctx.lineTo(headW * 0.98, headCenterY - headH * 0.02);
  ctx.lineTo(headW * 0.54, headCenterY - headH * 0.34);
  ctx.lineTo(headW * 0.26, headCenterY - headH * 0.02);
  ctx.lineTo(0, headCenterY - headH * 0.32);
  ctx.lineTo(-headW * 0.32, headCenterY + headH * 0.02);
  ctx.lineTo(-headW * 0.62, headCenterY - headH * 0.35);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Zigzag anime hair cel highlight
  ctx.strokeStyle = actor.hairHighlight;
  ctx.lineWidth = Math.max(2, headH * 0.1);
  ctx.beginPath();
  ctx.moveTo(-headW * 0.72, headCenterY - headH * 0.58);
  ctx.lineTo(-headW * 0.22, headCenterY - headH * 0.72);
  ctx.lineTo(headW * 0.18, headCenterY - headH * 0.62);
  ctx.lineTo(headW * 0.68, headCenterY - headH * 0.72);
  ctx.stroke();

  // Front articulated arm (wave / action strike / confident gesture)
  const frontElbowX = dir * s * 0.125;
  const frontElbowY = shoulderY + s * 0.12;
  const waveLift = actor.pose === 'wave' ? -s * 0.18 + Math.sin(t * 5.2) * s * 0.03 : 0;
  const frontHandX = actor.pose === 'combat' ? dir * s * 0.25 : dir * s * 0.175;
  const frontHandY = actor.pose === 'combat' ? shoulderY + s * 0.02 : shoulderY + s * 0.21 + waveLift;
  drawInkCapsuleLimb(ctx, dir * s * 0.088, shoulderY + s * 0.025, frontElbowX, frontElbowY, armW, actor.outfitMain);
  drawInkCapsuleLimb(ctx, frontElbowX, frontElbowY, frontHandX, frontHandY, armW * 0.82, actor.skinBase);

  // Expressive anime hand silhouette
  ctx.fillStyle = actor.skinBase;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(frontHandX, frontHandY, armW * 0.58, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.restore();
}

/**
 * Renders complete 2D cel-shaded anime character scene with multi-plane environment
 * parallax and articulated characters matched to prompt and story timing.
 */
export function renderAnimeCharacterScene(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  plan: PromptVisualPlan,
  state: EpisodeFrameState,
  motionPlan?: AnimeCameraMotionPlan
): void {
  const t = state.timeSec || 0;
  drawAnimeMountainAndBridgeBg(ctx, w, h, plan, t, motionPlan);

  const rawChars = Array.isArray(plan.specCharacters) ? plan.specCharacters : undefined;
  const cast = resolvePromptAnimeCast(
    plan.prompt,
    rawChars,
    state.shotIndex || 0,
    state.activeMotion || '',
    state.sceneType || 'dialogue'
  );

  const groundLineY = h * 0.86;
  const unitH = h * (state.shotIndex === 1 ? 0.78 : 0.68);
  const heroOffset = motionPlan?.layers.hero;

  ctx.save();
  if (heroOffset) {
    ctx.translate(heroOffset.offsetX * 0.35, heroOffset.offsetY * 0.28);
  }
  for (const actor of cast) {
    const px = w * actor.xRatio;
    drawCelShadedAnimeCharacter(ctx, px, groundLineY, unitH, actor, t);
  }
  ctx.restore();
}
