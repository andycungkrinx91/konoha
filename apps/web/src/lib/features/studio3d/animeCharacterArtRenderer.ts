/**
 * Articulated cel-shaded 2D anime character and scene renderer (Naruto / DBZ style)
 * for Yamanaka 2D Studio Canvas playback and Storyboard previews.
 * Zero rectangular bounding boxes or primitive circle-on-trapezoid placeholders.
 */
import type { AnimeCameraMotionPlan } from './animeLayeredMotion.ts';
import type { PromptVisualPlan } from './promptArtAnalyzer.ts';
import { drawAnimeSceneBackdrop } from './animeSceneBackdrops.ts';
import { drawCelShadedAnimalActor, isAnimalSpeciesOrActor } from './animeAnimalArtRenderer.ts';
import type { EpisodeFrameState } from './threlteEpisodeDirector.ts';

export type AnimeCharacterPose =
  | 'stand'
  | 'walk'
  | 'run'
  | 'dash'
  | 'combat'
  | 'jump'
  | 'wave'
  | 'explain'
  | 'talk'
  | 'sit'
  | 'comfort'
  | 'think';

export type AnimeCharacterExpression =
  | 'warm'
  | 'happy'
  | 'calm'
  | 'focused'
  | 'sad'
  | 'surprised'
  | 'determined';

export interface AnimeCastActorSpec {
  id: string;
  name: string;
  role: string;
  species?: string;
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
  pose: AnimeCharacterPose;
  expression: AnimeCharacterExpression;
}

const INK = '#1a1a2e';

const MULTILINGUAL_DUO_RE = /\b(kakak\s+beradik|beradik|kakak|adik|saudara|bersaudara|siblings?|brothers?|sisters?|twins?|duo|pair|couple|friends|sahabat|teman|family|keluarga|parent|mother|father|ibu|ayah|anak|teacher|student|guru|murid|siswa|versus|vs\.?|and|dan|with)\b/i;

function normalizePoseHint(
  rawPose: string,
  shotIndex: number,
  actorIndex: number,
  isAction: boolean,
  beatText = '',
  sceneType = ''
): AnimeCharacterPose {
  const clean = `${rawPose} ${beatText}`.trim().toLowerCase();
  if (isAction) {
    if (clean.includes('combat') || clean.includes('fight') || clean.includes('attack') || clean.includes('clash')) return 'combat';
    if (clean.includes('dash')) return 'dash';
    if (clean.includes('run') || clean.includes('sprint')) return 'run';
    if (clean.includes('jump') || clean.includes('leap')) return 'jump';
  }
  if (/\b(explain|teach|lesson|point|present|show|chalkboard)\b/.test(clean)) return actorIndex === 0 ? 'explain' : 'sit';
  if (/\b(comfort|hug|embrace|console|reassure|care)\b/.test(clean)) return 'comfort';
  if (/\b(sit|seat|desk|read|study|eat|dinner|meal)\b/.test(clean)) return 'sit';
  if (/\b(think|wonder|ponder|reflect)\b/.test(clean)) return 'think';
  if (/\b(wave|greet|hello|welcome)\b/.test(clean)) return 'wave';
  if (/\b(talk|speak|converse|discuss|chat|listen|answer)\b/.test(clean)) return actorIndex === shotIndex % 2 ? 'talk' : 'stand';
  if (/\b(walk|stride|stroll|step|path|journey)\b/.test(clean)) return 'walk';
  if (isAction) {
    if (shotIndex === 1) return 'dash';
    if (shotIndex === 2) return 'combat';
    if (shotIndex >= 3) return 'jump';
    return 'walk';
  }
  if (/(educational|study|classroom)/.test(sceneType.toLowerCase())) {
    if (shotIndex % 3 === 1) return actorIndex === 0 ? 'explain' : 'sit';
    if (shotIndex % 3 === 2) return actorIndex === 1 ? 'talk' : 'stand';
    return actorIndex === 0 ? 'talk' : 'sit';
  }
  const cycle: AnimeCharacterPose[] = ['stand', 'talk', 'walk', 'wave'];
  return cycle[(shotIndex + actorIndex) % cycle.length];
}

function normalizeExpressionHint(
  rawExpr: string,
  beatText: string,
  sceneType: string,
  isAction: boolean,
  shotIndex: number
): AnimeCharacterExpression {
  const ctx = `${rawExpr} ${beatText} ${sceneType}`.toLowerCase();
  if (/\b(sad|grief|cry|tear|farewell|miss|worry|worried|lonely|sorry)\b/.test(ctx)) return 'sad';
  if (/\b(surpris|shock|amaze|wow|gasp|discover|sudden)\b/.test(ctx)) return 'surprised';
  if (/\b(happy|joy|laugh|smile|cheer|celebrate|bright|delight)\b/.test(ctx)) return 'happy';
  if (/\b(focus|study|learn|explain|lesson|educational|think|serious|concentrate)\b/.test(ctx)) return 'focused';
  if (isAction || /\b(determin|fierce|clash|rival|combat)\b/.test(ctx)) return 'determined';
  const nonCombatExprs: AnimeCharacterExpression[] = ['warm', 'happy', 'calm', 'warm'];
  return nonCombatExprs[shotIndex % nonCombatExprs.length];
}

function isSiblingPrompt(lower: string): boolean {
  return /\b(kakak|beradik|adik|saudara|bersaudara|siblings?|brothers?|sisters?)\b/i.test(lower);
}

function resolveDefaultDuoNames(lower: string): [string, string] {
  if (/\b(ducks?|ducklings?|bebek)\b/i.test(lower)) {
    if (/\b(mother|mom|mama|ibu|induk|parent)\b/i.test(lower)) return ['Duck', 'Mother Duck'];
    return ['Duck', 'Friend Duck'];
  }
  if (isSiblingPrompt(lower)) return ['Kakak', 'Adik'];
  if (/\b(teacher|guru|dosen|lecturer)\b/i.test(lower)) return ['Teacher', 'Student'];
  if (/\b(mother|ibu|mom|mama)\b/i.test(lower)) return ['Mother', 'Child'];
  if (/\b(father|ayah|dad|papa)\b/i.test(lower)) return ['Father', 'Child'];
  if (/\b(family|keluarga)\b/i.test(lower)) return ['Parent', 'Child'];
  return ['Hero', 'Partner'];
}

export interface CastSceneContext {
  cameraAngle?: string;
  actionBeat?: string;
  shotDescription?: string;
  shotPose?: string;
  shotExpression?: string;
}

/**
 * Derives expressive 2D anime cast profiles from prompt text, optional AnimeStorySpec characters,
 * shot index, active motion cues, and per-shot cameraAngle/actionBeat/pose/expression metadata.
 */
export function resolvePromptAnimeCast(
  prompt: string,
  specCharacters?: ReadonlyArray<Record<string, unknown> | string>,
  shotIndex = 0,
  activeMotion = '',
  sceneType = 'dialogue',
  shotContext?: CastSceneContext
): AnimeCastActorSpec[] {
  const lower = prompt.toLowerCase();
  const beatText = `${shotContext?.actionBeat || ''} ${shotContext?.shotDescription || ''}`;
  const isAction = /\b(action|combat|chase|fight|duel|clash|battle)\b/i.test(`${lower} ${sceneType} ${activeMotion} ${beatText}`);
  const isShonenStyle = isAction || /\b(ninja|shinobi|shonen|naruto|dbz|saiyan)\b/i.test(lower);
  const wantsScarf = isShonenStyle || /\b(scarf|winter|snow|cold|courier)\b/i.test(lower);
  const siblingHint = isSiblingPrompt(lower);
  const rawChars = Array.isArray(specCharacters) ? specCharacters : [];
  const wantsDuo = rawChars.length >= 2 || MULTILINGUAL_DUO_RE.test(lower);

  const primaryObj = typeof rawChars[0] === 'object' && rawChars[0] !== null ? (rawChars[0] as Record<string, unknown>) : {};
  const secondaryObj = typeof rawChars[1] === 'object' && rawChars[1] !== null ? (rawChars[1] as Record<string, unknown>) : {};

  const [defaultLeadName, defaultPartnerName] = resolveDefaultDuoNames(lower);
  const rawLeadName = typeof rawChars[0] === 'string' ? rawChars[0] : String(primaryObj.name || '').trim();
  const rawPartnerName = typeof rawChars[1] === 'string' ? rawChars[1] : String(secondaryObj.name || '').trim();

  const leadName = rawLeadName && !/^(?:aoi|shinobi lead|01_)/i.test(rawLeadName) ? rawLeadName : defaultLeadName;
  const partnerName = rawPartnerName && !/^(?:ren|challenger|02_)/i.test(rawPartnerName) ? rawPartnerName : defaultPartnerName;

  const leadPose = normalizePoseHint(shotContext?.shotPose || activeMotion || String(primaryObj.pose || ''), shotIndex, 0, isAction, beatText, sceneType);
  const partnerPose = normalizePoseHint(shotContext?.shotPose || activeMotion || String(secondaryObj.pose || ''), shotIndex, 1, isAction, beatText, sceneType);
  const leadExpr = normalizeExpressionHint(shotContext?.shotExpression || String(primaryObj.expression || ''), beatText, sceneType, isAction, shotIndex);
  const partnerExpr = normalizeExpressionHint(shotContext?.shotExpression || String(secondaryObj.expression || ''), beatText, sceneType, isAction, shotIndex + 1);

  const angleLower = String(shotContext?.cameraAngle || '').toLowerCase();
  const isOts = angleLower.includes('over-the-shoulder') || angleLower.includes('over the shoulder') || angleLower.includes('reverse');
  const isSideWalk = leadPose === 'walk' && !isAction && shotIndex >= 2;
  const leadX = !wantsDuo ? 0.5 : (isOts ? 0.24 : (isSideWalk ? 0.37 : (shotIndex % 2 === 1 ? 0.35 : 0.39)));
  const partnerX = isOts ? 0.62 : (isSideWalk ? 0.59 : (shotIndex % 2 === 1 ? 0.65 : 0.61));

  const isDuckPrompt = /\b(ducks?|ducklings?|bebek)\b/i.test(lower);
  const leadSpecies = String(primaryObj.species || (isDuckPrompt ? 'duckling' : 'human_apprentice'));
  const partnerSpecies = String(secondaryObj.species || (isDuckPrompt ? (/\b(mother|mom|ibu|induk|parent)\b/i.test(lower) ? 'mother_duck' : 'duckling') : 'human_apprentice'));

  const lead: AnimeCastActorSpec = {
    id: String(primaryObj.id || (isDuckPrompt ? 'duck' : '01_lead')),
    name: leadName,
    role: String(primaryObj.role || (isDuckPrompt ? 'duckling_protagonist' : siblingHint ? 'older_sibling' : 'protagonist')),
    species: leadSpecies,
    hairBase: String(primaryObj.hairColor || '#1e2749'),
    hairHighlight: '#4a66a8',
    skinBase: '#fdd7bc',
    skinShadow: '#ebae8a',
    eyeColor: '#2563eb',
    outfitMain: String(primaryObj.outfitColor || (isDuckPrompt ? '#fef08a' : isShonenStyle ? '#1d4ed8' : '#2563eb')),
    outfitShadow: '#1e3a8a',
    innerShirt: '#f8fafc',
    accent: String(primaryObj.accentColor || '#f59e0b'),
    heightScale: (Number(primaryObj.heightScale) > 0 ? Number(primaryObj.heightScale) : (isDuckPrompt ? 0.72 : 1.0)) * (isOts ? 1.12 : 1.0),
    xRatio: leadX,
    facing: 1,
    spikyHair: isShonenStyle && !isDuckPrompt,
    hasScarf: wantsScarf && !isDuckPrompt,
    pose: leadPose,
    expression: leadExpr
  };

  if (!wantsDuo) return [lead];

  const partner: AnimeCastActorSpec = {
    id: String(secondaryObj.id || (isDuckPrompt ? 'mother_duck' : '02_partner')),
    name: partnerName,
    role: String(secondaryObj.role || (isDuckPrompt ? 'mother' : siblingHint ? 'younger_sibling' : 'companion')),
    species: partnerSpecies,
    hairBase: String(secondaryObj.hairColor || '#4a1d1f'),
    hairHighlight: '#8c3b3d',
    skinBase: '#fde0c8',
    skinShadow: '#ebb795',
    eyeColor: '#0284c7',
    outfitMain: String(secondaryObj.outfitColor || (isDuckPrompt ? '#f8fafc' : '#0d9488')),
    outfitShadow: '#115e59',
    innerShirt: '#fef3c7',
    accent: String(secondaryObj.accentColor || '#38bdf8'),
    heightScale: Number(secondaryObj.heightScale) > 0 ? Number(secondaryObj.heightScale) : (isDuckPrompt ? 1.0 : siblingHint ? 0.84 : 0.94),
    xRatio: partnerX,
    facing: isSideWalk || isDuckPrompt ? 1 : -1,
    spikyHair: isShonenStyle && isAction && !isDuckPrompt,
    hasScarf: wantsScarf && isAction && !isDuckPrompt,
    pose: partnerPose,
    expression: partnerExpr
  };

  return [lead, partner];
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
  const isSit = actor.pose === 'sit';
  const strideFreq = isRun ? 7.5 : isWalk ? 4.2 : 2.2;
  const bobY = isSit ? -s * 0.14 : (isRun ? Math.abs(Math.sin(t * strideFreq)) * s * 0.045 : Math.sin(t * 2.4 + actor.xRatio * 5) * s * 0.015);
  const leanRad = actor.pose === 'dash' ? 0.22 * actor.facing : (actor.pose === 'combat' ? 0.14 * actor.facing : (actor.pose === 'comfort' ? 0.07 * actor.facing : 0));
  const legSwing = isSit ? s * 0.02 : (isRun ? Math.sin(t * strideFreq) * s * 0.13 : isWalk ? Math.sin(t * strideFreq) * s * 0.07 : s * 0.03);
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

  // Expressive anime brows & mouth driven by shot expression
  const expr = actor.expression;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.0;
  const browTilt = expr === 'determined' ? 0.18 : (expr === 'sad' ? -0.1 : (expr === 'surprised' ? -0.14 : -0.02));
  const browLift = expr === 'surprised' ? 0.44 : 0.34;
  ctx.beginPath();
  ctx.moveTo(dir * headW * 0.08 - eyeOffsetX - headW * 0.24, eyeY - headH * (browLift - browTilt * 0.5));
  ctx.lineTo(dir * headW * 0.08 - eyeOffsetX + headW * 0.2, eyeY - headH * (browLift + browTilt * 0.5));
  ctx.moveTo(dir * headW * 0.08 + eyeOffsetX - headW * 0.2, eyeY - headH * (browLift + browTilt * 0.5));
  ctx.lineTo(dir * headW * 0.08 + eyeOffsetX + headW * 0.24, eyeY - headH * (browLift - browTilt * 0.5));
  ctx.stroke();

  // Crisp nose flick & expression-matched mouth
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(dir * headW * 0.12, headCenterY + headH * 0.36);
  ctx.lineTo(dir * headW * 0.18, headCenterY + headH * 0.48);
  if (expr === 'surprised') {
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(dir * headW * 0.04, headCenterY + headH * 0.71, headW * 0.1, headH * 0.08, 0, 0, Math.PI * 2);
  } else {
    const smileCurve = expr === 'happy' || expr === 'warm' ? 0.84 : (expr === 'sad' ? 0.6 : 0.72);
    ctx.moveTo(-headW * 0.2, headCenterY + headH * 0.68);
    ctx.quadraticCurveTo(dir * headW * 0.05, headCenterY + headH * smileCurve, headW * 0.22, headCenterY + headH * 0.67);
  }
  ctx.stroke();

  // Layered anime front hair (spiky for shonen/action, neat natural parted bangs for non-combat)
  ctx.fillStyle = actor.hairBase;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.3;
  ctx.beginPath();
  if (actor.spikyHair) {
    ctx.moveTo(-headW * 1.08, headCenterY - headH * 0.05);
    ctx.lineTo(-headW * 1.48, headCenterY - headH * 0.56);
    ctx.lineTo(-headW * 0.92, headCenterY - headH * 0.72);
    ctx.lineTo(-headW * 0.96, headCenterY - headH * 1.38);
    ctx.lineTo(-headW * 0.28, headCenterY - headH * 0.98);
    ctx.lineTo(headW * 0.12, headCenterY - headH * 1.46);
    ctx.lineTo(headW * 0.58, headCenterY - headH * 0.95);
    ctx.lineTo(headW * 1.24, headCenterY - headH * 1.24);
    ctx.lineTo(headW * 1.08, headCenterY - headH * 0.58);
    ctx.lineTo(headW * 1.46, headCenterY - headH * 0.34);
    ctx.lineTo(headW * 0.98, headCenterY - headH * 0.02);
  } else {
    ctx.moveTo(-headW * 1.04, headCenterY + headH * 0.05);
    ctx.quadraticCurveTo(-headW * 1.15, headCenterY - headH * 0.95, 0, headCenterY - headH * 1.08);
    ctx.quadraticCurveTo(headW * 1.15, headCenterY - headH * 0.95, headW * 1.04, headCenterY + headH * 0.05);
  }
  ctx.lineTo(headW * 0.54, headCenterY - headH * 0.34);
  ctx.lineTo(headW * 0.26, headCenterY - headH * 0.04);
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

  // Front articulated arm driven by shot pose (explain, wave, talk, comfort, think, combat)
  const frontElbowX = actor.pose === 'think' ? dir * s * 0.08 : dir * s * 0.125;
  const frontElbowY = actor.pose === 'explain' || actor.pose === 'wave' ? shoulderY + s * 0.04 : shoulderY + s * 0.12;
  const waveLift = actor.pose === 'wave' ? -s * 0.18 + Math.sin(t * 5.2) * s * 0.03 : 0;
  const frontHandX = actor.pose === 'combat'
    ? dir * s * 0.25
    : (actor.pose === 'explain' || actor.pose === 'comfort' ? dir * s * 0.23 : (actor.pose === 'think' ? dir * s * 0.03 : dir * s * 0.175));
  const frontHandY = actor.pose === 'combat'
    ? shoulderY + s * 0.02
    : (actor.pose === 'explain' ? shoulderY - s * 0.04 + Math.sin(t * 3.5) * s * 0.015
      : (actor.pose === 'talk' || actor.pose === 'comfort' ? shoulderY + s * 0.09 + Math.sin(t * 3.0) * s * 0.015
        : (actor.pose === 'think' ? headCenterY + headH * 0.85 : shoulderY + s * 0.21 + waveLift)));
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
  drawAnimeSceneBackdrop(ctx, w, h, plan, state, t, motionPlan);

  const rawChars = Array.isArray(plan.specCharacters) ? plan.specCharacters : undefined;
  const cast = resolvePromptAnimeCast(
    plan.prompt,
    rawChars,
    state.shotIndex || 0,
    state.activeMotion || '',
    state.sceneType || 'dialogue',
    {
      cameraAngle: state.cameraAngle,
      actionBeat: state.actionBeat,
      shotDescription: state.shotDescription,
      shotPose: state.shotPose,
      shotExpression: state.shotExpression
    }
  );

  const angleLower = String(state.cameraAngle || '').toLowerCase();
  const isClose = angleLower.includes('close') || angleLower.includes('portrait');
  const isWide = angleLower.includes('wide') || angleLower.includes('establish') || angleLower.includes('pull');
  const groundLineY = h * (angleLower.includes('low') ? 0.9 : (isClose ? 0.96 : 0.86));
  const unitH = h * (isClose ? 0.84 : (isWide ? 0.6 : (state.shotIndex === 1 ? 0.76 : 0.68)));
  const heroOffset = motionPlan?.layers.hero;

  ctx.save();
  if (heroOffset) {
    ctx.translate(heroOffset.offsetX * 0.35, heroOffset.offsetY * 0.28);
  }
  for (const actor of cast) {
    const px = w * actor.xRatio;
    if (isAnimalSpeciesOrActor(actor)) {
      drawCelShadedAnimalActor(ctx, px, groundLineY, unitH, actor, t);
    } else {
      drawCelShadedAnimeCharacter(ctx, px, groundLineY, unitH, actor, t);
    }
  }
  ctx.restore();
}
