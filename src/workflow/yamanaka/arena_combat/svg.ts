/**
 * SVG frame renderer for the arena-combat scene, in a flat 2D anime idiom.
 *
 * Cel shading, ink outlines and a limited palette, because the deliverable is anime and not
 * photographic: shapes read as drawn line art, fills are flat with one shadow tone, and
 * motion is expressed with speed lines and impact bursts rather than blur. Every element is
 * computed from the spec, so the same frame number always produces the same bytes.
 */

import type { ArenaCombatSpecV4, ArenaShotV4, BeatAction, FighterSpecV4 } from './schema.js';
import { actionAtTime, hashSeed, makeRandom, shotAtFrame } from './schema.js';

export interface CameraState {
  readonly scale: number;
  readonly tx: number;
  readonly ty: number;
  readonly rotate: number;
}

interface LimbAngles {
  readonly shoulderFront: number;
  readonly elbowFront: number;
  readonly shoulderBack: number;
  readonly elbowBack: number;
  readonly hipFront: number;
  readonly kneeFront: number;
  readonly hipBack: number;
  readonly kneeBack: number;
  readonly lean: number;
  readonly bodyY: number;
  readonly advance: number;
  readonly weapon: number;
}

const GROUND_RATIO = 0.78;
const HEAD_RATIO = 0.052;
const TAU = Math.PI * 2;

const STAGE_LIGHT = {
  day: { skyTop: '#8fd3f4', skyBottom: '#e8f6ff', haze: '#ffffff', rim: '#fff3c4', shadow: 'rgba(30,50,90,0.28)' },
  dusk: { skyTop: '#ff9a6b', skyBottom: '#ffd9a0', haze: '#ffd2a1', rim: '#ffe9b0', shadow: 'rgba(90,40,60,0.32)' },
  shadow: { skyTop: '#2b2350', skyBottom: '#6d4a8a', haze: '#c9a9ff', rim: '#e6c9ff', shadow: 'rgba(10,5,25,0.45)' }
} as const;

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function poly(points: readonly (readonly [number, number])[]): string {
  return points.map(([x, y]) => `${round(x)},${round(y)}`).join(' ');
}

function escapeXml(text: string): string {
  return text.replace(/[<>&"']/g, (character) => {
    if (character === '<') return '&lt;';
    if (character === '>') return '&gt;';
    if (character === '&') return '&amp;';
    if (character === '"') return '&quot;';
    return '&apos;';
  });
}

/** Camera placement for a frame: each move drifts continuously, never holding still. */
export function cameraAt(spec: ArenaCombatSpecV4, frame: number): CameraState {
  const shot = shotAtFrame(spec, frame);
  const span = Math.max(1, shot.b - shot.a);
  const progress = Math.min(1, Math.max(0, (frame - shot.a) / span));
  switch (shot.camera) {
    case 'push_in':
      return { scale: 1 + 0.16 * progress, tx: -26 * progress, ty: 10 * progress, rotate: 0 };
    case 'track_left':
      return { scale: 1.06, tx: 90 - 180 * progress, ty: -6, rotate: -0.4 };
    case 'track_right':
      return { scale: 1.06, tx: -90 + 180 * progress, ty: -6, rotate: 0.4 };
    case 'low_angle':
      return { scale: 1.1 + 0.05 * progress, tx: 18 * progress, ty: 34 - 26 * progress, rotate: -0.8 };
    default:
      return { scale: 1 + 0.05 * progress, tx: -30 + 60 * progress, ty: 6 * progress, rotate: 0.2 };
  }
}

function poseFor(action: BeatAction, phase: number, facing: 1 | -1): LimbAngles {
  const breathe = Math.sin(phase * TAU);
  const settled: LimbAngles = {
    shoulderFront: 26,
    elbowFront: 34,
    shoulderBack: -22,
    elbowBack: -18,
    hipFront: 12,
    kneeFront: 8,
    hipBack: -14,
    kneeBack: -10,
    lean: 2,
    bodyY: breathe * 2.4,
    advance: 0,
    weapon: 0
  };
  switch (action) {
    case 'dash':
      return { ...settled, lean: 20, advance: 70, shoulderFront: -48, elbowFront: -30, shoulderBack: 62, elbowBack: 40, hipFront: 34, kneeFront: 46, hipBack: -38, kneeBack: -30, weapon: -10 };
    case 'strike':
      return { ...settled, lean: 12, advance: 120, shoulderFront: -84, elbowFront: -8, shoulderBack: 34, elbowBack: 22, hipFront: 30, kneeFront: 20, hipBack: -28, kneeBack: -18, weapon: -6 };
    case 'guard':
      return { ...settled, lean: -8, advance: 40, shoulderFront: -34, elbowFront: -96, shoulderBack: -18, elbowBack: -78, hipFront: 20, kneeFront: 26, hipBack: -22, kneeBack: -16, weapon: 70 };
    case 'impact':
      return { ...settled, lean: -22, advance: 10, shoulderFront: 58, elbowFront: 26, shoulderBack: 44, elbowBack: 18, hipFront: 18, kneeFront: 10, hipBack: -30, kneeBack: -22, weapon: 40 };
    case 'recover':
      return { ...settled, lean: -6, advance: 30, shoulderFront: 40, elbowFront: 30, shoulderBack: -34, elbowBack: -26, hipFront: 22, kneeFront: 30, hipBack: -24, kneeBack: -20, weapon: 20 };
    case 'ko':
      return { ...settled, lean: -74, advance: 40, shoulderFront: 88, elbowFront: 62, shoulderBack: 74, elbowBack: 54, hipFront: 46, kneeFront: 28, hipBack: -20, kneeBack: -12, weapon: 90 };
    default:
      return { ...settled, lean: settled.lean * facing };
  }
}

function fighterSvg(
  spec: ArenaCombatSpecV4,
  fighter: FighterSpecV4,
  frame: number,
  opponentCenterX: number
): string {
  const seconds = frame / spec.fps;
  const action = actionAtTime(spec, fighter.id, seconds);
  const shot = shotAtFrame(spec, frame);
  const span = Math.max(1, shot.b - shot.a);
  const localPhase = (frame - shot.a) / span;
  const facing: 1 | -1 = fighter.homeX <= 0.5 ? 1 : -1;
  const pose = poseFor(action, seconds * 1.6, facing);
  const groundY = spec.height * GROUND_RATIO;
  const height = spec.height * 0.34 * fighter.scale;
  const baseX = spec.width * fighter.homeX;
  const towardCenter = Math.sign(opponentCenterX - baseX) || facing;
  const x = baseX + pose.advance * towardCenter;
  const hipY = groundY + pose.bodyY - height * 0.42;
  const shoulderY = hipY - height * 0.3;
  const headR = spec.height * HEAD_RATIO * fighter.scale;
  const headX = x + Math.sin(pose.lean * (Math.PI / 180)) * height * 0.1;
  const headY = shoulderY - headR * 1.25;
  const palette = fighter.palette;
  const rad = Math.PI / 180;
  const armLength = height * 0.2;
  const forearmLength = height * 0.18;
  const thighLength = height * 0.24;
  const shinLength = height * 0.22;

  const jointPoint = (originX: number, originY: number, angle: number, length: number): readonly [number, number] => [
    originX + Math.sin(angle * rad) * length * facing,
    originY + Math.cos(angle * rad) * length
  ];
  const frontShoulder = jointPoint(x, shoulderY, pose.shoulderFront, armLength);
  const frontHand = jointPoint(frontShoulder[0], frontShoulder[1], pose.shoulderFront + pose.elbowFront, forearmLength);
  const backShoulder = jointPoint(x, shoulderY, pose.shoulderBack, armLength);
  const backHand = jointPoint(backShoulder[0], backShoulder[1], pose.shoulderBack + pose.elbowBack, forearmLength);
  const frontThigh = jointPoint(x, hipY, pose.hipFront, thighLength);
  const frontFoot = jointPoint(frontThigh[0], frontThigh[1], pose.hipFront + pose.kneeFront, shinLength);
  const backThigh = jointPoint(x, hipY, pose.hipBack, thighLength);
  const backFoot = jointPoint(backThigh[0], backThigh[1], pose.hipBack + pose.kneeBack, shinLength);

  const torsoWidth = height * 0.16;
  const torso = poly([
    [x - torsoWidth * 0.62, shoulderY],
    [x + torsoWidth * 0.62, shoulderY],
    [x + torsoWidth * 0.42, hipY],
    [x - torsoWidth * 0.42, hipY]
  ]);
  const spikes: (readonly [number, number])[] = [];
  for (let index = 0; index < 7; index += 1) {
    const spread = (index / 6 - 0.5) * headR * 2.1;
    const spikeLength = headR * (index % 2 === 0 ? 2.5 : 1.7);
    spikes.push([headX + spread, headY - spikeLength]);
    spikes.push([headX + spread + headR * 0.16, headY - headR * 0.2]);
  }
  const outline = '#12101a';
  const strokeWidth = Math.max(1.6, height * 0.011);

  const parts = [
    `<ellipse cx="${round(x)}" cy="${round(groundY + 4)}" rx="${round(height * 0.2)}" ry="${round(height * 0.036)}" fill="${palette.secondary}" opacity="0.28"/>`,
    `<polyline points="${poly(spikes)}" fill="${palette.accent}" stroke="${outline}" stroke-width="${round(strokeWidth)}" stroke-linejoin="round"/>`,
    `<line x1="${round(x)}" y1="${round(hipY)}" x2="${round(backThigh[0])}" y2="${round(backThigh[1])}" stroke="${outline}" stroke-width="${round(strokeWidth * 3.4)}" stroke-linecap="round"/>`,
    `<line x1="${round(backThigh[0])}" y1="${round(backThigh[1])}" x2="${round(backFoot[0])}" y2="${round(backFoot[1])}" stroke="${outline}" stroke-width="${round(strokeWidth * 3)}" stroke-linecap="round"/>`,
    `<line x1="${round(x)}" y1="${round(shoulderY)}" x2="${round(backShoulder[0])}" y2="${round(backShoulder[1])}" stroke="${outline}" stroke-width="${round(strokeWidth * 2.6)}" stroke-linecap="round"/>`,
    `<line x1="${round(backShoulder[0])}" y1="${round(backShoulder[1])}" x2="${round(backHand[0])}" y2="${round(backHand[1])}" stroke="${outline}" stroke-width="${round(strokeWidth * 2.3)}" stroke-linecap="round"/>`,
    `<polygon points="${torso}" fill="${palette.primary}" stroke="${outline}" stroke-width="${round(strokeWidth * 1.4)}" stroke-linejoin="round"/>`,
    `<polygon points="${poly([
      [x, shoulderY + 2],
      [x + torsoWidth * 0.5 * facing, shoulderY + height * 0.05],
      [x + torsoWidth * 0.34 * facing, hipY - 2],
      [x, hipY - 2]
    ])}" fill="${palette.secondary}" opacity="0.55"/>`,
    `<line x1="${round(x)}" y1="${round(hipY)}" x2="${round(frontThigh[0])}" y2="${round(frontThigh[1])}" stroke="${outline}" stroke-width="${round(strokeWidth * 3.6)}" stroke-linecap="round"/>`,
    `<line x1="${round(frontThigh[0])}" y1="${round(frontThigh[1])}" x2="${round(frontFoot[0])}" y2="${round(frontFoot[1])}" stroke="${outline}" stroke-width="${round(strokeWidth * 3.2)}" stroke-linecap="round"/>`,
    `<circle cx="${round(headX)}" cy="${round(headY)}" r="${round(headR)}" fill="${palette.skin}" stroke="${outline}" stroke-width="${round(strokeWidth * 1.4)}"/>`
  ];

  const eyeY = headY - headR * 0.12;
  const eyeOffset = headR * 0.36;
  const eyeWidth = Math.max(1.4, headR * 0.22);
  parts.push(
    `<ellipse cx="${round(headX + eyeOffset * facing)}" cy="${round(eyeY)}" rx="${round(eyeWidth)}" ry="${round(eyeWidth * 1.5)}" fill="${palette.accent}"/>`,
    `<ellipse cx="${round(headX - eyeOffset * facing * 0.6)}" cy="${round(eyeY)}" rx="${round(eyeWidth * 0.7)}" ry="${round(eyeWidth * 1.2)}" fill="${palette.accent}" opacity="0.75"/>`
  );

  parts.push(
    `<line x1="${round(x)}" y1="${round(shoulderY)}" x2="${round(frontShoulder[0])}" y2="${round(frontShoulder[1])}" stroke="${outline}" stroke-width="${round(strokeWidth * 2.8)}" stroke-linecap="round"/>`,
    `<line x1="${round(frontShoulder[0])}" y1="${round(frontShoulder[1])}" x2="${round(frontHand[0])}" y2="${round(frontHand[1])}" stroke="${outline}" stroke-width="${round(strokeWidth * 2.5)}" stroke-linecap="round"/>`
  );

  if (fighter.weapon !== 'none') {
    const bladeAngle = (pose.shoulderFront + pose.elbowFront + pose.weapon) * rad;
    const bladeLength = height * (fighter.weapon === 'kunai' ? 0.14 : 0.3);
    const tipX = frontHand[0] + Math.sin(bladeAngle) * bladeLength * facing;
    const tipY = frontHand[1] + Math.cos(bladeAngle) * bladeLength;
    parts.push(
      `<line x1="${round(frontHand[0])}" y1="${round(frontHand[1])}" x2="${round(tipX)}" y2="${round(tipY)}" stroke="#eef3ff" stroke-width="${round(strokeWidth * 1.8)}" stroke-linecap="round"/>`,
      `<line x1="${round(frontHand[0])}" y1="${round(frontHand[1])}" x2="${round(tipX)}" y2="${round(tipY)}" stroke="${outline}" stroke-width="${round(strokeWidth * 0.7)}" stroke-linecap="round" opacity="0.6"/>`
    );
  }

  if (action === 'dash') {
    for (let line = 0; line < 5; line += 1) {
      const offset = (line - 2) * height * 0.06;
      const startX = x - towardCenter * height * 0.1;
      parts.push(
        `<line x1="${round(startX)}" y1="${round(shoulderY + offset)}" x2="${round(startX - towardCenter * height * (0.42 + line * 0.04))}" y2="${round(shoulderY + offset)}" stroke="${palette.accent}" stroke-width="${round(strokeWidth * 0.9)}" opacity="${round(0.5 - line * 0.06)}" stroke-linecap="round"/>`
      );
    }
  }

  return `<g data-actor="${fighter.id}" data-action="${action}" data-frame-in-shot="${round(localPhase)}">${parts.join('')}</g>`;
}

function crowdLayer(spec: ArenaCombatSpecV4, light: keyof typeof STAGE_LIGHT): string {
  const random = makeRandom(hashSeed(`${spec.title}:crowd:${spec.layout.crowdSeed}`));
  const palette = STAGE_LIGHT[light];
  const horizon = spec.height * (light === 'shadow' ? 0.46 : 0.4);
  const parts: string[] = [];
  for (let row = 0; row < spec.layout.audienceRows; row += 1) {
    const depth = row / Math.max(1, spec.layout.audienceRows - 1);
    const y = horizon - row * spec.height * 0.035;
    const radius = spec.height * (0.011 + depth * 0.004);
    for (let seat = 0; seat < spec.layout.audiencePerRow; seat += 1) {
      const x = ((seat + 0.5) / spec.layout.audiencePerRow) * spec.width + (random() - 0.5) * spec.width * 0.012;
      const sway = Math.sin((seat + row) * 0.7 + random() * TAU) * radius * 0.4;
      const tone = random() > 0.5 ? palette.haze : palette.rim;
      parts.push(
        `<circle cx="${round(x)}" cy="${round(y + sway)}" r="${round(radius)}" fill="${tone}" stroke="${'#12101a'}" stroke-width="0.8" opacity="${round(0.32 + depth * 0.4)}"/>`
      );
    }
  }
  return `<g data-layer="crowd">${parts.join('')}</g>`;
}

function arenaLayer(spec: ArenaCombatSpecV4, shot: ArenaShotV4): string {
  const palette = STAGE_LIGHT[shot.light] ?? STAGE_LIGHT.day;
  const groundY = spec.height * GROUND_RATIO;
  const gateHeight = spec.height * 0.34;
  const bannerWidth = spec.width * 0.2;
  const bannerY = spec.height * 0.2;
  const banner = (x: number, label: string, align: 'left' | 'right'): string => {
    const originX = align === 'left' ? x : x - bannerWidth;
    return (
      `<g data-layer="banner"><rect x="${round(originX)}" y="${round(bannerY)}" width="${round(bannerWidth)}" height="${round(spec.height * 0.075)}" fill="${palette.shadow}" stroke="#12101a" stroke-width="2"/>` +
      `<text x="${round(originX + bannerWidth / 2)}" y="${round(bannerY + spec.height * 0.052)}" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="${round(spec.height * 0.038)}" fill="${palette.rim}">${escapeXml(label)}</text></g>`
    );
  };
  const gate = (x: number, flip: number): string =>
    `<g data-layer="gate" transform="translate(${round(x)} ${round(groundY)}) scale(${flip} 1)">` +
    `<path d="M ${round(-spec.width * 0.055)} 0 L ${round(-spec.width * 0.055)} ${round(-gateHeight * 0.7)} Q 0 ${round(-gateHeight)} ${round(spec.width * 0.055)} ${round(-gateHeight * 0.7)} L ${round(spec.width * 0.055)} 0" fill="${palette.shadow}" stroke="#12101a" stroke-width="3"/>` +
    `<rect x="${round(-spec.width * 0.075)}" y="${round(-gateHeight * 0.18)}" width="${round(spec.width * 0.15)}" height="${round(spec.height * 0.02)}" fill="${palette.rim}" stroke="#12101a" stroke-width="3"/></g>`;

  return [
    `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${palette.skyTop}"/><stop offset="1" stop-color="${palette.skyBottom}"/></linearGradient></defs>`,
    `<rect width="${spec.width}" height="${spec.height}" fill="url(#sky)"/>`,
    crowdLayer(spec, shot.light),
    gate(spec.width * 0.12, 1),
    gate(spec.width * 0.88, -1),
    `<ellipse cx="${round(spec.width / 2)}" cy="${round(groundY + spec.height * 0.1)}" rx="${round(spec.width * 0.62)}" ry="${round(spec.height * 0.26)}" fill="${spec.layout.floorTint}" stroke="#12101a" stroke-width="3"/>`,
    `<ellipse cx="${round(spec.width / 2)}" cy="${round(groundY + spec.height * 0.1)}" rx="${round(spec.width * 0.44)}" ry="${round(spec.height * 0.16)}" fill="${palette.haze}" opacity="0.18"/>`,
    banner(spec.width * 0.03, spec.layout.bannerLeft, 'left'),
    banner(spec.width * 0.97, spec.layout.bannerRight, 'right')
  ].join('');
}

function effectLayer(spec: ArenaCombatSpecV4, frame: number): string {
  const parts: string[] = [];
  const random = makeRandom(hashSeed(`${spec.title}:dust`));
  for (let mote = 0; mote < 22; mote += 1) {
    const x = random() * spec.width;
    const speed = 0.6 + random();
    const y = spec.height * (0.85 - ((frame * speed * 0.4) % (spec.height * 0.55)) / spec.height);
    parts.push(`<circle cx="${round(x)}" cy="${round(y)}" r="${round(1 + random() * 2)}" fill="#fff" opacity="0.16"/>`);
  }
  for (const fighter of spec.fighters) {
    if (actionAtTime(spec, fighter.id, frame / spec.fps) !== 'impact') continue;
    const burstX = spec.width * fighter.homeX;
    const burstY = spec.height * GROUND_RATIO - spec.height * 0.2 * fighter.scale;
    const ringR = spec.height * (0.1 + ((frame % 6) / 6) * 0.06);
    parts.push(
      `<circle cx="${round(burstX)}" cy="${round(burstY)}" r="${round(ringR)}" fill="none" stroke="${fighter.palette.accent}" stroke-width="${round(spec.height * 0.008)}" opacity="0.8"/>`
    );
    for (let ray = 0; ray < 10; ray += 1) {
      const angle = (ray / 10) * TAU + frame * 0.02;
      parts.push(
        `<line x1="${round(burstX + Math.cos(angle) * ringR)}" y1="${round(burstY + Math.sin(angle) * ringR)}" x2="${round(burstX + Math.cos(angle) * ringR * 1.7)}" y2="${round(burstY + Math.sin(angle) * ringR * 1.7)}" stroke="${fighter.palette.accent}" stroke-width="${round(spec.height * 0.005)}" opacity="0.65" stroke-linecap="round"/>`
      );
    }
  }
  return `<g data-layer="effects">${parts.join('')}</g>`;
}

/** One frame as a standalone SVG document. */
export function renderFrameSvg(spec: ArenaCombatSpecV4, frame: number): string {
  const shot = shotAtFrame(spec, frame);
  const camera = cameraAt(spec, frame);
  const centerX = spec.width / 2;
  const fighters = spec.fighters
    .map((fighter) => fighterSvg(spec, fighter, frame, centerX))
    .join('');
  const transform =
    `translate(${round(centerX + camera.tx)} ${round(spec.height / 2 + camera.ty)}) ` +
    `rotate(${round(camera.rotate)}) scale(${round(camera.scale)}) translate(${round(-centerX)} ${round(-spec.height / 2)})`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.width}" height="${spec.height}" viewBox="0 0 ${spec.width} ${spec.height}" data-frame="${frame}" data-shot="${shot.id}" data-camera="${shot.camera}" data-light="${shot.light}">`,
    `<g transform="${transform}">`,
    arenaLayer(spec, shot),
    fighters,
    effectLayer(spec, frame),
    '</g>',
    '</svg>'
  ].join('');
}

/** Frames where a beat changes action, so a reviewer can spot-check every transition. */
export function beatFrames(spec: ArenaCombatSpecV4): readonly number[] {
  const frames = new Set<number>();
  for (const beat of spec.beats) {
    frames.add(Math.min(spec.totalFrames - 1, Math.max(0, Math.round(beat.start * spec.fps))));
    frames.add(Math.min(spec.totalFrames - 1, Math.max(0, Math.round(beat.end * spec.fps) - 1)));
  }
  return [...frames].sort((a, b) => a - b);
}
