/**
 * Cel-shaded 2D animal & non-human character renderer for Yamanaka Studio Canvas playback.
 * Renders expressive ducks, birds, and creatures with curved plumage, beaks, wings,
 * webbed feet, and glossy eyes rather than human anatomy.
 */
import type { AnimeCastActorSpec } from './animeCharacterArtRenderer.ts';

const INK = '#1a1a2e';
const ANIMAL_SPECIES_RE = /\b(duckling|mother_duck|duck|bird|owl|swan|goose|penguin|fox|cat|dog|bear|rabbit|bunny|deer|wolf|frog|dragon|creature|animal)\b/i;

export function isAnimalSpeciesOrActor(actor: Pick<AnimeCastActorSpec, 'species' | 'name' | 'role'>): boolean {
  const ctx = `${actor.species || ''} ${actor.name || ''} ${actor.role || ''}`;
  return ANIMAL_SPECIES_RE.test(ctx);
}

function drawDuckActor(
  ctx: CanvasRenderingContext2D,
  x: number,
  groundY: number,
  unitH: number,
  actor: AnimeCastActorSpec,
  t: number
): void {
  const s = unitH * Math.max(0.55, Math.min(1.22, actor.heightScale || 0.85));
  const facing = actor.facing;
  const isMother = actor.species === 'mother_duck' || /mother|mom|ibu/i.test(actor.name);
  const waddle = actor.pose === 'walk' || actor.pose === 'run' ? Math.sin(t * 5.2 + (facing > 0 ? 0 : 1.3)) : Math.sin(t * 2.1);
  const bob = Math.abs(waddle) * s * 0.018;
  const wingFlap = actor.pose === 'wave' || actor.expression === 'happy'
    ? Math.sin(t * 7.5) * 0.24
    : Math.sin(t * 3.2) * 0.08;

  const coatMain = isMother ? '#f8fafc' : (actor.outfitMain && actor.outfitMain !== '#2563eb' ? actor.outfitMain : '#fef08a');
  const coatShadow = isMother ? '#e2e8f0' : '#facc15';
  const billMain = '#fb923c';
  const billShadow = '#ea580c';

  ctx.save();
  ctx.translate(x, groundY + bob);
  ctx.scale(facing, 1);

  // Ground / river ripple rings under feet
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(0, 2, s * 0.34, s * 0.055, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // Animated orange webbed legs & feet
  const strideBack = -waddle * s * 0.05;
  const strideFront = waddle * s * 0.05;
  for (const [legX, footShift] of [[-s * 0.06, strideBack], [s * 0.07, strideFront]]) {
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.4;
    ctx.fillStyle = billMain;
    ctx.beginPath();
    ctx.moveTo(legX, -s * 0.14);
    ctx.lineTo(legX + footShift, -s * 0.02);
    ctx.lineTo(legX + footShift + s * 0.11, s * 0.01);
    ctx.quadraticCurveTo(legX + footShift + s * 0.03, s * 0.03, legX + footShift - s * 0.04, 0);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Soft elliptical feathered torso + tail plume
  ctx.fillStyle = coatMain;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(-s * 0.28, -s * 0.32);
  ctx.quadraticCurveTo(-s * 0.36, -s * 0.2, -s * 0.24, -s * 0.12);
  ctx.bezierCurveTo(-s * 0.06, -s * 0.06, s * 0.2, -s * 0.1, s * 0.24, -s * 0.27);
  ctx.bezierCurveTo(s * 0.26, -s * 0.38, s * 0.16, -s * 0.45, s * 0.06, -s * 0.46);
  ctx.quadraticCurveTo(-s * 0.1, -s * 0.44, -s * 0.22, -s * 0.37);
  ctx.quadraticCurveTo(-s * 0.33, -s * 0.42, -s * 0.28, -s * 0.32);
  ctx.closePath();
  ctx.fill();

  // Cel belly shadow crescent
  ctx.save();
  ctx.clip();
  ctx.fillStyle = coatShadow;
  ctx.beginPath();
  ctx.ellipse(-s * 0.02, -s * 0.14, s * 0.3, s * 0.12, -0.08, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.stroke();

  // Graceful neck connecting body to rounded crown & cheek
  const headX = s * 0.14;
  const headY = -s * 0.57;
  const headR = s * (isMother ? 0.125 : 0.14);

  ctx.fillStyle = coatMain;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.3;
  ctx.beginPath();
  ctx.moveTo(s * 0.02, -s * 0.42);
  ctx.quadraticCurveTo(s * 0.05, -s * 0.54, headX - headR * 0.4, headY);
  ctx.arc(headX, headY, headR, Math.PI, Math.PI * 3, false);
  ctx.quadraticCurveTo(s * 0.24, -s * 0.46, s * 0.2, -s * 0.34);
  ctx.fill();
  ctx.stroke();

  // Little crown fluff tuft for duckling or smooth sweep for mother duck
  ctx.beginPath();
  ctx.moveTo(headX - headR * 0.3, headY - headR * 0.92);
  ctx.quadraticCurveTo(headX - headR * 0.6, headY - headR * 1.25, headX - headR * 0.05, headY - headR * 0.96);
  ctx.fillStyle = coatMain;
  ctx.fill();
  ctx.stroke();

  // Curved two-part orange bill/beak
  ctx.fillStyle = billMain;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.moveTo(headX + headR * 0.72, headY - headR * 0.12);
  ctx.bezierCurveTo(headX + headR * 1.65, headY - headR * 0.24, headX + headR * 1.85, headY + headR * 0.15, headX + headR * 1.55, headY + headR * 0.28);
  ctx.quadraticCurveTo(headX + headR * 1.05, headY + headR * 0.34, headX + headR * 0.68, headY + headR * 0.22);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Bill lower lip shade
  ctx.fillStyle = billShadow;
  ctx.beginPath();
  ctx.moveTo(headX + headR * 0.72, headY + headR * 0.14);
  ctx.quadraticCurveTo(headX + headR * 1.28, headY + headR * 0.22, headX + headR * 1.54, headY + headR * 0.18);
  ctx.stroke();

  // Expressive eye + rosy cheek blush
  const eyeX = headX + headR * 0.26;
  const eyeY = headY - headR * 0.12;
  ctx.fillStyle = 'rgba(253, 164, 175, 0.55)';
  ctx.beginPath();
  ctx.ellipse(headX - headR * 0.05, headY + headR * 0.32, headR * 0.26, headR * 0.14, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.ellipse(eyeX, eyeY, headR * 0.19, headR * 0.23, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(eyeX + headR * 0.06, eyeY - headR * 0.07, headR * 0.075, 0, Math.PI * 2);
  ctx.fill();

  // Layered feathered wing (cel-shaded + ink scallops)
  ctx.save();
  ctx.translate(-s * 0.02, -s * 0.28);
  ctx.rotate(wingFlap);
  ctx.fillStyle = isMother ? '#e2e8f0' : '#fde047';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.moveTo(s * 0.08, -s * 0.04);
  ctx.bezierCurveTo(-s * 0.06, -s * 0.12, -s * 0.24, -s * 0.06, -s * 0.23, s * 0.05);
  ctx.quadraticCurveTo(-s * 0.14, s * 0.13, -s * 0.04, s * 0.09);
  ctx.quadraticCurveTo(s * 0.05, s * 0.08, s * 0.08, -s * 0.04);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  ctx.restore();
}

function drawQuadrupedAnimalActor(
  ctx: CanvasRenderingContext2D,
  x: number,
  groundY: number,
  unitH: number,
  actor: AnimeCastActorSpec,
  t: number
): void {
  const s = unitH * Math.max(0.55, Math.min(1.18, actor.heightScale || 0.85));
  const coat = actor.outfitMain && actor.outfitMain !== '#2563eb' ? actor.outfitMain : '#ea580c';
  const accent = actor.accent || '#fef3c7';
  const bob = Math.sin(t * 4) * s * 0.015;

  ctx.save();
  ctx.translate(x, groundY + bob);
  ctx.scale(actor.facing, 1);

  // Fluffy tail curve
  ctx.fillStyle = coat;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(-s * 0.18, -s * 0.22);
  ctx.bezierCurveTo(-s * 0.36, -s * 0.34, -s * 0.35, -s * 0.52, -s * 0.2, -s * 0.48);
  ctx.quadraticCurveTo(-s * 0.14, -s * 0.36, -s * 0.14, -s * 0.22);
  ctx.fill();
  ctx.stroke();

  // Legs
  for (const lx of [-s * 0.12, -s * 0.04, s * 0.08, s * 0.15]) {
    ctx.beginPath();
    ctx.roundRect(lx - s * 0.03, -s * 0.2, s * 0.06, s * 0.2, s * 0.03);
    ctx.fill();
    ctx.stroke();
  }

  // Torso
  ctx.beginPath();
  ctx.ellipse(0, -s * 0.26, s * 0.22, s * 0.13, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Head + pointy ears + snout
  const hx = s * 0.16;
  const hy = -s * 0.44;
  ctx.beginPath();
  ctx.moveTo(hx - s * 0.08, hy - s * 0.06);
  ctx.lineTo(hx - s * 0.12, hy - s * 0.22);
  ctx.lineTo(hx - s * 0.01, hy - s * 0.1);
  ctx.moveTo(hx + s * 0.02, hy - s * 0.1);
  ctx.lineTo(hx + s * 0.09, hy - s * 0.22);
  ctx.lineTo(hx + s * 0.09, hy - s * 0.06);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.ellipse(hx, hy, s * 0.12, s * 0.11, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.ellipse(hx + s * 0.1, hy + s * 0.03, s * 0.07, s * 0.045, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.beginPath();
  ctx.arc(hx + s * 0.05, hy - s * 0.02, s * 0.022, 0, Math.PI * 2);
  ctx.arc(hx + s * 0.16, hy + s * 0.02, s * 0.022, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

/** Paint cel-shaded 2D duck, bird, or creature geometry without human proportions. */
export function drawCelShadedAnimalActor(
  ctx: CanvasRenderingContext2D,
  x: number,
  groundY: number,
  unitH: number,
  actor: AnimeCastActorSpec,
  t: number
): void {
  const ctxLabel = `${actor.species || ''} ${actor.name || ''}`.toLowerCase();
  if (/\b(duck|duckling|mother_duck|bird|owl|swan|goose|penguin)\b/.test(ctxLabel)) {
    drawDuckActor(ctx, x, groundY, unitH, actor, t);
    return;
  }
  drawQuadrupedAnimalActor(ctx, x, groundY, unitH, actor, t);
}
