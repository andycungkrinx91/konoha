/**
 * Pure 60fps 2D Anime Motion Kinematics & Smooth Pose-Transition Physics Engine.
 * Drives continuous physical arcs (idle breathing, sprint run with turn squash,
 * parabolic crouch->launch->apex->fall->landing jump cycle, and lateral combat dash)
 * with zero discrete slideshow snapping.
 */

import type { AnimeMotionMode, NinjaProfile } from './ninjaRoster.ts';

export type NinjaPoseKey =
  | 'front'
  | 'action'
  | 'walk'
  | 'crouch'
  | 'jump'
  | 'fall'
  | 'dash'
  | 'work'
  | 'ult';

export interface NinjaKinematicState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: number;
  turnScaleX: number;
  rotZ: number;
  scaleX: number;
  scaleY: number;
  poseKey: NinjaPoseKey;
  phaseLabel: string;
  shadowScaleX: number;
  shadowOpacity: number;
  vfxScale: number;
  vfxOpacity: number;
  vfxRotZ: number;
  afterimageOpacity: number;
  sparkSpeed: number;
  blinkOpacity?: number;
}

export function normalizeMotionMode(mode: string | null | undefined): 'idle' | 'run' | 'jump' | 'combat' {
  const m = String(mode || '').trim().toLowerCase();
  if (m === 'run' || m === 'patrol' || m === 'sprint') return 'run';
  if (m === 'jump' || m === 'fall' || m === 'leap') return 'jump';
  if (m === 'combat' || m === 'dash' || m === 'attack' || m === 'work') return 'combat';
  return 'idle';
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function computeContainFit(aspect: number, maxW = 2.45, maxH = 1.98): { w: number; h: number } {
  const safeMaxW = Math.max(0.2, Number(maxW) || 2.45);
  const safeMaxH = Math.max(0.2, Number(maxH) || 1.98);
  const ar = Number.isFinite(aspect) && aspect > 0 ? Math.max(0.25, Math.min(4, aspect)) : 0.75;
  if (safeMaxH * ar <= safeMaxW) {
    return { w: safeMaxH * ar, h: safeMaxH };
  }
  return { w: safeMaxW, h: safeMaxW / ar };
}

export function resolveNinjaPoseUrl(ninja: NinjaProfile, poseKey: NinjaPoseKey | (string & {})): string {
  switch (poseKey) {
    case 'action': return ninja.actionSrc;
    case 'walk': return ninja.walkSrc;
    case 'crouch': return ninja.crouchSrc;
    case 'jump': return ninja.jumpSrc;
    case 'fall': return ninja.fallSrc;
    case 'dash': return ninja.dashSrc;
    case 'work': return ninja.workSrc;
    case 'ult': return ninja.ultSrc;
    default: return ninja.frontSrc;
  }
}

function evalIdle(t: number, px: number, py: number): NinjaKinematicState {
  const breath01 = 0.5 - 0.5 * Math.cos((t * Math.PI * 2) / 3.0);
  const breath = breath01 * 2 - 1;
  const sway = Math.sin(t * 1.15);
  const blinkU = (((t % 5.0) + 5.0) % 5.0) / 5.0;
  const blinkOpacity = blinkU >= 0.94 && blinkU < 0.97
    ? Math.sin(((blinkU - 0.94) / 0.03) * Math.PI) * 0.65
    : 0;
  return {
    x: px * 0.1 + sway * 0.035,
    y: py * 0.05 + breath01 * 0.036,
    vx: Math.cos(t * 1.15) * 0.04,
    vy: Math.sin((t * Math.PI * 2) / 3.0) * 0.08,
    facing: 1,
    turnScaleX: 1,
    rotZ: -px * 0.06 + sway * 0.022,
    scaleX: 1 - breath01 * 0.01,
    scaleY: 1 + breath01 * 0.03,
    poseKey: 'front',
    phaseLabel: 'Breathing',
    shadowScaleX: 0.95 - breath01 * 0.04,
    shadowOpacity: 0.3,
    vfxScale: 1.6 + breath * 0.07,
    vfxOpacity: 0.24 + breath01 * 0.12,
    vfxRotZ: t * 0.28,
    afterimageOpacity: 0,
    sparkSpeed: 0.45,
    blinkOpacity
  };
}

function evalRun(t: number, px: number, py: number): NinjaKinematicState {
  // Continuous lateral ninja sprint across the stage with smooth turn-around squash
  const traverseFreq = 1.45;
  const xRaw = Math.sin(t * traverseFreq) * 0.68;
  const vx = Math.cos(t * traverseFreq) * 0.68 * traverseFreq;
  const speedRatio = Math.min(1, Math.abs(vx) / (0.68 * traverseFreq));
  const facing = vx >= 0 ? 1 : -1;
  // Smooth horizontal turn compression when reversing direction at edges
  const turnScaleX = 0.58 + 0.42 * smoothstep(0.05, 0.42, speedRatio);

  // Double-frequency anime running footstep cadence
  const stridePhase = t * 11.2;
  const hop = Math.abs(Math.sin(stridePhase));
  const vy = Math.cos(stridePhase) * Math.sign(Math.sin(stridePhase) || 1) * 1.4;

  const y = py * 0.04 + hop * 0.19 - 0.04;
  const squash = Math.cos(stridePhase * 2) * 0.045;
  const lean = -facing * (0.11 + speedRatio * 0.08) + Math.sin(stridePhase) * 0.03;

  return {
    x: xRaw + px * 0.06,
    y,
    vx,
    vy,
    facing,
    turnScaleX,
    rotZ: lean,
    scaleX: (1.03 - squash) * turnScaleX,
    scaleY: 0.98 + squash + hop * 0.05,
    poseKey: speedRatio > 0.26 ? 'walk' : 'action',
    phaseLabel: speedRatio > 0.26 ? 'Sprinting' : 'Pivot Turn',
    shadowScaleX: 1.02 - hop * 0.24,
    shadowOpacity: 0.34 - hop * 0.11,
    vfxScale: 1.7 + speedRatio * 0.22,
    vfxOpacity: 0.28 + speedRatio * 0.24,
    vfxRotZ: t * 0.9,
    afterimageOpacity: speedRatio * 0.38,
    sparkSpeed: 1.4
  };
}

function evalJump(t: number, px: number, py: number): NinjaKinematicState {
  // Full 2.2s continuous 5-phase anime jump & fall physics arc
  const cycleDur = 2.2;
  const u = ((t % cycleDur) + cycleDur) % cycleDur / cycleDur;

  if (u < 0.16) {
    // Anticipation crouch before explosive jump
    const p = smoothstep(0, 0.16, u);
    return {
      x: px * 0.06,
      y: -0.14 * p,
      vx: 0,
      vy: -0.4 * (1 - p),
      facing: 1,
      turnScaleX: 1,
      rotZ: -0.05 * p,
      scaleX: 1 + 0.16 * p,
      scaleY: 1 - 0.18 * p,
      poseKey: 'crouch',
      phaseLabel: 'Crouch Coil',
      shadowScaleX: 1 + 0.18 * p,
      shadowOpacity: 0.38,
      vfxScale: 1.45 + 0.25 * p,
      vfxOpacity: 0.32 + 0.2 * p,
      vfxRotZ: t * 0.8,
      afterimageOpacity: 0.05,
      sparkSpeed: 1.1
    };
  }

  if (u < 0.84) {
    // Parabolic flight arc: y(s) = 4 * H * s * (1 - s), s in [0, 1]
    const s = (u - 0.16) / 0.68;
    const peakHeight = 0.78;
    const y = 4 * peakHeight * s * (1 - s) + py * 0.04;
    const vy = 4 * peakHeight * (1 - 2 * s);
    const x = Math.sin(s * Math.PI) * 0.22 + px * 0.08;
    const vx = Math.cos(s * Math.PI) * 0.22;

    const isRising = s < 0.42;
    const isApex = s >= 0.42 && s <= 0.58;
    const stretch = Math.min(0.16, Math.abs(vy) * 0.055);
    const poseKey: NinjaPoseKey = isRising || isApex ? 'jump' : 'fall';
    const phaseLabel = isRising ? 'Launch Arc' : (isApex ? 'Apex Float' : 'Gravity Fall');
    const airTilt = isRising ? -0.09 * (1 - s) : (isApex ? Math.sin((s - 0.42) * 18) * 0.05 : 0.11 * (s - 0.5));

    return {
      x,
      y,
      vx,
      vy,
      facing: 1,
      turnScaleX: 1,
      rotZ: airTilt,
      scaleX: 1 - stretch * 0.72,
      scaleY: 1 + stretch,
      poseKey,
      phaseLabel,
      shadowScaleX: Math.max(0.42, 0.98 - (y / peakHeight) * 0.52),
      shadowOpacity: Math.max(0.12, 0.34 - (y / peakHeight) * 0.2),
      vfxScale: 1.85 + (y / peakHeight) * 0.3,
      vfxOpacity: 0.42 + Math.abs(vy) * 0.12,
      vfxRotZ: t * 1.5,
      afterimageOpacity: Math.min(0.44, 0.14 + Math.abs(vy) * 0.11),
      sparkSpeed: 1.8
    };
  }

  // Ground impact squash & damped spring recovery
  const r = (u - 0.84) / 0.16;
  const impact = Math.sin(r * Math.PI);
  const damped = Math.exp(-r * 3.8) * Math.cos(r * Math.PI * 2.2);
  return {
    x: px * 0.06,
    y: -0.15 * impact,
    vx: 0,
    vy: -0.6 * (1 - r),
    facing: 1,
    turnScaleX: 1,
    rotZ: 0.04 * damped,
    scaleX: 1 + 0.22 * impact,
    scaleY: 1 - 0.22 * impact,
    poseKey: r < 0.62 ? 'crouch' : 'front',
    phaseLabel: 'Landing Impact',
    shadowScaleX: 1 + 0.28 * impact,
    shadowOpacity: 0.32 + 0.14 * impact,
    vfxScale: 1.7 + 0.42 * impact,
    vfxOpacity: 0.38 + 0.34 * impact,
    vfxRotZ: t * 1.1,
    afterimageOpacity: 0.12 * (1 - r),
    sparkSpeed: 1.2
  };
}

function evalCombatDash(t: number, px: number, py: number): NinjaKinematicState {
  // 2.6s fluid anime combat sequence: coil -> lateral dash -> weapon strike -> ultimate flash -> evade backstep
  const cycleDur = 2.6;
  const u = ((t % cycleDur) + cycleDur) % cycleDur / cycleDur;

  if (u < 0.16) {
    // Anticipation coil
    const p = smoothstep(0, 0.16, u);
    return {
      x: -0.22 * p + px * 0.05,
      y: -0.07 * p + py * 0.03,
      vx: -0.45,
      vy: 0,
      facing: 1,
      turnScaleX: 1,
      rotZ: 0.07 * p,
      scaleX: 1 + 0.08 * p,
      scaleY: 1 - 0.09 * p,
      poseKey: 'action',
      phaseLabel: 'Chakra Coil',
      shadowScaleX: 1.08,
      shadowOpacity: 0.36,
      vfxScale: 1.75 + 0.3 * p,
      vfxOpacity: 0.58 + 0.22 * p,
      vfxRotZ: t * 1.8,
      afterimageOpacity: 0.18,
      sparkSpeed: 2.1
    };
  }

  if (u < 0.42) {
    // High-speed lateral dash across the stage
    const p = smoothstep(0.16, 0.42, u);
    const x = -0.22 + p * 0.86;
    const vx = 2.6 * Math.sin(p * Math.PI);
    return {
      x: x + px * 0.05,
      y: Math.sin(p * Math.PI) * 0.12 + py * 0.03,
      vx,
      vy: 0.15,
      facing: 1,
      turnScaleX: 1,
      rotZ: -0.18 * Math.sin(p * Math.PI) - 0.06,
      scaleX: 1.12 + 0.08 * Math.sin(p * Math.PI),
      scaleY: 0.92,
      poseKey: 'dash',
      phaseLabel: 'Shadow Dash',
      shadowScaleX: 1.18,
      shadowOpacity: 0.28,
      vfxScale: 2.1 + 0.28 * Math.sin(p * Math.PI),
      vfxOpacity: 0.85,
      vfxRotZ: t * 2.6,
      afterimageOpacity: 0.56,
      sparkSpeed: 3.1
    };
  }

  if (u < 0.72) {
    // Weapon strike -> ultimate burst follow-through
    const p = (u - 0.42) / 0.3;
    const burst = Math.sin(p * Math.PI);
    const useUlt = p > 0.52;
    return {
      x: 0.64 - p * 0.22 + px * 0.05,
      y: burst * 0.22 + py * 0.04,
      vx: 0.4 * burst,
      vy: Math.cos(p * Math.PI) * 0.6,
      facing: 1,
      turnScaleX: 1,
      rotZ: -0.08 + burst * 0.07,
      scaleX: 1.06 + burst * 0.06,
      scaleY: 1.03 + burst * 0.06,
      poseKey: useUlt ? 'ult' : 'work',
      phaseLabel: useUlt ? 'Ultimate Surge' : 'Weapon Strike',
      shadowScaleX: 1.04 - burst * 0.22,
      shadowOpacity: 0.32 - burst * 0.1,
      vfxScale: 2.28 + burst * 0.38,
      vfxOpacity: 0.92,
      vfxRotZ: t * 3.0,
      afterimageOpacity: 0.42 * burst + 0.14,
      sparkSpeed: 3.4
    };
  }

  // Agile evasion backstep recovery to origin
  const p = smoothstep(0.72, 1.0, u);
  const hop = Math.sin(p * Math.PI);
  const x = 0.42 * (1 - p);
  return {
    x: x + px * 0.05,
    y: hop * 0.24 + py * 0.03,
    vx: -1.6 * hop,
    vy: Math.cos(p * Math.PI) * 0.7,
    facing: 1,
    turnScaleX: 1,
    rotZ: 0.12 * hop,
    scaleX: 1 - hop * 0.06,
    scaleY: 1 + hop * 0.08,
    poseKey: p < 0.55 ? 'dash' : 'action',
    phaseLabel: 'Evasion Recovery',
    shadowScaleX: 0.96 - hop * 0.2,
    shadowOpacity: 0.3 - hop * 0.1,
    vfxScale: 1.9 - p * 0.2,
    vfxOpacity: 0.72 - p * 0.28,
    vfxRotZ: t * 1.9,
    afterimageOpacity: 0.38 * hop,
    sparkSpeed: 2.2
  };
}

export function evaluateNinjaKinematics(
  mode: AnimeMotionMode | string,
  elapsedSec: number,
  pointerX = 0,
  pointerY = 0,
  reducedMotion = false
): NinjaKinematicState {
  const canonical = normalizeMotionMode(mode);
  const t = Number.isFinite(elapsedSec) ? Math.max(0, elapsedSec) : 0;
  const px = Number.isFinite(pointerX) ? Math.max(-1, Math.min(1, pointerX)) : 0;
  const py = Number.isFinite(pointerY) ? Math.max(-1, Math.min(1, pointerY)) : 0;

  if (reducedMotion) {
    const poseKey: NinjaPoseKey = canonical === 'combat' ? 'work' : (canonical === 'run' ? 'walk' : (canonical === 'jump' ? 'jump' : 'front'));
    return {
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      facing: 1,
      turnScaleX: 1,
      rotZ: 0,
      scaleX: 1,
      scaleY: 1,
      poseKey,
      phaseLabel: 'Reduced Motion',
      shadowScaleX: 0.94,
      shadowOpacity: 0.28,
      vfxScale: 1.65,
      vfxOpacity: canonical === 'combat' ? 0.55 : 0.24,
      vfxRotZ: 0,
      afterimageOpacity: 0,
      sparkSpeed: 0
    };
  }

  if (canonical === 'run') return evalRun(t, px, py);
  if (canonical === 'jump') return evalJump(t, px, py);
  if (canonical === 'combat') return evalCombatDash(t, px, py);
  return evalIdle(t, px, py);
}
