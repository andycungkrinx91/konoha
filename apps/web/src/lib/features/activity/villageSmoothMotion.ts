/**
 * Smooth 60fps 2D village motion kinematics, sprite cross-fading, asset preloading,
 * and exponentially damped cursor-anchored camera controller for the Konoha 2D Village.
 */

import type { NinjaProfile } from '#lib/shared/ui/ninjaRoster.ts';
import { evaluateNinjaKinematics, resolveNinjaPoseUrl, smoothstep, type NinjaPoseKey } from '#lib/shared/ui/ninjaKinematics.ts';
import { getNinjaBySlug } from '#lib/shared/ui/ninjaRoster.ts';
import { evaluateBreathingMod, resolveDashRunPoseKey } from './villageDynamics.ts';
import { VIEW_W, VIEW_H, CENTER_X, CENTER_Y, isNodeWorking } from './spiderLayout.ts';

export const CROSSFADE_SEC = 0.22;
export const PATROL_CYCLE_SEC = 14.5;
export const CAMERA_DAMP_LAMBDA = 12.5;

export interface CourtyardPatrolState {
  offsetX: number;
  offsetY: number;
  bobY: number;
  facing: number;
  turnScaleX: number;
  scaleX: number;
  scaleY: number;
  leanDeg: number;
  poseKey: NinjaPoseKey;
  phaseLabel: string;
  movingSpeed: number;
}

export interface SpriteCrossfadeState {
  prevHref: string;
  currHref: string;
  blend: number;
}

export interface SmoothCameraState {
  zoom: number;
  panX: number;
  panY: number;
}

const preloadedPoseUrls = new Set<string>();

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function hashSlugSeed(slug: string): number {
  const clean = String(slug || '').trim().toLowerCase();
  if (!clean) return 0;
  let h = 0;
  for (let i = 0; i < clean.length; i += 1) {
    h = (h * 31 + clean.charCodeAt(i)) % 997;
  }
  return (h / 997) * Math.PI * 2;
}

/**
 * Preloads and decodes all ninja sprite pose WebPs once so frame cross-fades never pop.
 */
export function preloadNinjaPoseAssets(roster: NinjaProfile[]): number {
  if (typeof Image === 'undefined' || !Array.isArray(roster)) return 0;
  let queued = 0;
  const poseFields: Array<keyof NinjaProfile> = [
    'frontSrc',
    'actionSrc',
    'walkSrc',
    'crouchSrc',
    'jumpSrc',
    'fallSrc',
    'dashSrc',
    'workSrc',
    'ultSrc',
    'vfxSrc'
  ];
  for (const ninja of roster) {
    if (!ninja) continue;
    for (const field of poseFields) {
      const url = ninja[field];
      if (typeof url !== 'string' || !url || preloadedPoseUrls.has(url)) continue;
      preloadedPoseUrls.add(url);
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      queued += 1;
    }
  }
  return queued;
}

/**
 * Evaluates natural, calm 60fps courtyard patrol vs desk focus motion for a 2D village ninja.
 * Replaces abrupt in-place vibration with smooth curved strolls, pauses, and soft turn squash.
 */
export function evaluateCourtyardPatrol(params: {
  slug: string;
  timeSec: number;
  working: boolean;
  reducedMotion: boolean;
  isHub?: boolean;
  formationMode?: 'auto' | 'idle' | 'run' | 'jump' | 'combat';
}): CourtyardPatrolState {
  const { slug, working, reducedMotion, isHub = false, formationMode = 'auto' } = params;
  const t = Number.isFinite(params.timeSec) ? Math.max(0, params.timeSec) : 0;

  if (reducedMotion) {
    return {
      offsetX: 0,
      offsetY: 0,
      bobY: 0,
      facing: 1,
      turnScaleX: 1,
      scaleX: 1,
      scaleY: 1,
      leanDeg: 0,
      poseKey: working ? 'work' : 'front',
      phaseLabel: working ? 'Focused at Desk' : 'Standby',
      movingSpeed: 0
    };
  }

  const seed = hashSlugSeed(slug);

  if (working) {
    // Settle calmly behind/beside station console with periodic chakra surge
    const sway = Math.sin(t * 2.1 + seed);
    const surgeWave = (((t + seed) % 6.4) + 6.4) % 6.4;
    const isSurging = surgeWave > 4.9;
    const cadence = Math.abs(Math.sin(t * 3.8 + seed));
    return {
      offsetX: Number((sway * (isHub ? 3.2 : 2.4)).toFixed(2)),
      offsetY: Number((-2.5 + Math.cos(t * 1.9 + seed) * 1.2).toFixed(2)),
      bobY: Number((-cadence * 3.4).toFixed(2)),
      facing: 1,
      turnScaleX: 1,
      scaleX: Number((1 - cadence * 0.014).toFixed(4)),
      scaleY: Number((1 + cadence * 0.032).toFixed(4)),
      leanDeg: Number((sway * 1.4).toFixed(2)),
      poseKey: isSurging ? 'ult' : 'work',
      phaseLabel: isSurging ? 'Chakra Surge' : 'Focused at Desk',
      movingSpeed: 0
    };
  }

  if (formationMode === 'combat') {
    const bounce = 0.5 - 0.5 * Math.cos(t * 2.8 + seed);
    return {
      offsetX: Number((Math.sin(t * 1.4 + seed) * 6).toFixed(2)),
      offsetY: Number((Math.cos(t * 1.4 + seed) * 2).toFixed(2)),
      bobY: Number((-bounce * 3.0).toFixed(2)),
      facing: Math.cos(t * 1.4 + seed) >= 0 ? 1 : -1,
      turnScaleX: 1,
      scaleX: 1.02,
      scaleY: Number((0.99 + bounce * 0.035).toFixed(4)),
      leanDeg: Number((Math.cos(t * 1.4 + seed) * -3.5).toFixed(2)),
      poseKey: bounce > 0.65 ? 'work' : 'action',
      phaseLabel: 'Combat Stance',
      movingSpeed: 8
    };
  }

  // Smooth courtyard patrol: alternate leisurely figure-8 stroll with calm inspection pauses
  const cyclePos = (((t + seed * 2.1) % PATROL_CYCLE_SEC) + PATROL_CYCLE_SEC) % PATROL_CYCLE_SEC;
  const u = cyclePos / PATROL_CYCLE_SEC;
  const ampX = isHub ? 24 : 18;
  const ampY = isHub ? 7.5 : 5.5;

  // Smooth speed envelope: gentle pause near u in [0.42..0.56] and [0.90..1.0]
  const pauseOut = 1 - smoothstep(0.36, 0.44, u) * (1 - smoothstep(0.54, 0.62, u));
  const pauseEnd = 1 - smoothstep(0.84, 0.91, u) + smoothstep(0.97, 1.0, u);
  const strideEnvelope = clamp(Math.min(pauseOut, pauseEnd), 0, 1);

  const theta = u * Math.PI * 2;
  const rawX = Math.sin(theta) * ampX;
  const rawY = Math.sin(theta * 2) * ampY * 0.65;
  const vx = Math.cos(theta) * ((ampX * Math.PI * 2) / PATROL_CYCLE_SEC) * strideEnvelope;
  const speed = Math.abs(vx);
  const rawFacing = Math.cos(theta) >= 0 ? 1 : -1;

  // Soft horizontal compression across direction reversals so sprite flips smoothly
  const turnRatio = clamp(Math.abs(Math.cos(theta)) / 0.28, 0, 1);
  const turnScaleX = 0.68 + 0.32 * smoothstep(0, 1, turnRatio);

  const isWalking = strideEnvelope > 0.35 && speed > 2.2;
  const stepLift = isWalking ? Math.abs(Math.sin(t * 4.4 + seed)) * 2.2 * strideEnvelope : 0;
  const breath = 0.5 - 0.5 * Math.cos((t + seed) * 2.09);

  return {
    offsetX: Number(rawX.toFixed(2)),
    offsetY: Number(rawY.toFixed(2)),
    bobY: Number((-stepLift - breath * 1.1).toFixed(2)),
    facing: rawFacing,
    turnScaleX: Number(turnScaleX.toFixed(3)),
    scaleX: Number((1 - breath * 0.012).toFixed(4)),
    scaleY: Number((1 + breath * 0.028 + (isWalking ? 0.012 : 0)).toFixed(4)),
    leanDeg: Number((-vx * 0.26).toFixed(2)),
    poseKey: isWalking ? 'walk' : 'front',
    phaseLabel: isWalking ? 'Courtyard Stroll' : 'Courtyard Watch',
    movingSpeed: Number(speed.toFixed(2))
  };
}

/**
 * Advances dual-image sprite cross-fades cleanly without abrupt frame pops.
 */
export function stepSpriteCrossfades(
  current: Record<string, SpriteCrossfadeState>,
  desiredHrefs: Record<string, string>,
  dtSec: number,
  reducedMotion = false
): Record<string, SpriteCrossfadeState> {
  const dt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(0.1, dtSec) : 0.016;
  const next: Record<string, SpriteCrossfadeState> = {};

  for (const [id, desired] of Object.entries(desiredHrefs)) {
    if (!desired) continue;
    const prev = current[id];
    if (!prev) {
      next[id] = { prevHref: desired, currHref: desired, blend: 1 };
      continue;
    }
    if (reducedMotion) {
      next[id] = { prevHref: desired, currHref: desired, blend: 1 };
      continue;
    }
    if (prev.currHref !== desired) {
      next[id] = {
        prevHref: prev.currHref,
        currHref: desired,
        blend: Math.min(1, dt / CROSSFADE_SEC)
      };
      continue;
    }
    if (prev.blend < 1) {
      const nextBlend = Math.min(1, prev.blend + dt / CROSSFADE_SEC);
      next[id] = {
        prevHref: nextBlend >= 1 ? prev.currHref : prev.prevHref,
        currHref: prev.currHref,
        blend: nextBlend
      };
    } else {
      next[id] = prev;
    }
  }
  return next;
}

export function resolveCrossfadeOpacities(state: SpriteCrossfadeState | null | undefined, fallbackHref: string): {
  prevHref: string;
  currHref: string;
  prevOpacity: number;
  currOpacity: number;
} {
  if (!state || !state.currHref) {
    return { prevHref: fallbackHref, currHref: fallbackHref, prevOpacity: 0, currOpacity: 1 };
  }
  if (state.blend >= 0.999 || state.prevHref === state.currHref) {
    return { prevHref: state.currHref, currHref: state.currHref, prevOpacity: 0, currOpacity: 1 };
  }
  const alpha = smoothstep(0, 1, state.blend);
  return {
    prevHref: state.prevHref,
    currHref: state.currHref,
    prevOpacity: Number((1 - alpha).toFixed(3)),
    currOpacity: Number(alpha.toFixed(3))
  };
}

/**
 * Exponentially damped camera interpolation so zoom/pan converge smoothly at any refresh rate.
 */
export function stepSmoothCamera(
  current: SmoothCameraState,
  target: SmoothCameraState,
  dtSec: number,
  reducedMotion = false,
  lambda = CAMERA_DAMP_LAMBDA
): SmoothCameraState {
  if (reducedMotion || !Number.isFinite(dtSec) || dtSec <= 0) {
    return {
      zoom: clamp(target.zoom, 0.5, 2.8),
      panX: Number.isFinite(target.panX) ? target.panX : 0,
      panY: Number.isFinite(target.panY) ? target.panY : 0
    };
  }
  const factor = 1 - Math.exp(-Math.max(1, lambda) * Math.min(0.08, dtSec));
  const nextZoom = current.zoom + (target.zoom - current.zoom) * factor;
  const nextPanX = current.panX + (target.panX - current.panX) * factor;
  const nextPanY = current.panY + (target.panY - current.panY) * factor;

  const done =
    Math.abs(target.zoom - nextZoom) < 0.0008 &&
    Math.abs(target.panX - nextPanX) < 0.08 &&
    Math.abs(target.panY - nextPanY) < 0.08;

  if (done) {
    return { zoom: target.zoom, panX: target.panX, panY: target.panY };
  }
  return {
    zoom: Number(nextZoom.toFixed(4)),
    panX: Number(nextPanX.toFixed(2)),
    panY: Number(nextPanY.toFixed(2))
  };
}

/**
 * Computes a cursor-anchored wheel zoom target in 1280x760 SVG village space.
 */
export function computeCursorZoomTarget(params: {
  clientX: number;
  clientY: number;
  rect: { left: number; top: number; width: number; height: number } | null | undefined;
  currentZoom: number;
  currentPanX: number;
  currentPanY: number;
  deltaY: number;
}): SmoothCameraState {
  const prevZoom = clamp(params.currentZoom, 0.5, 2.8);
  const prevPanX = Number.isFinite(params.currentPanX) ? params.currentPanX : 0;
  const prevPanY = Number.isFinite(params.currentPanY) ? params.currentPanY : 0;
  const step = params.deltaY < 0 ? 1.14 : 1 / 1.14;
  const nextZoom = clamp(Number((prevZoom * step).toFixed(3)), 0.55, 2.8);

  const rect = params.rect;
  if (!rect || rect.width <= 1 || rect.height <= 1 || !Number.isFinite(params.clientX) || !Number.isFinite(params.clientY)) {
    return { zoom: nextZoom, panX: prevPanX, panY: prevPanY };
  }

  // Convert client pointer inside SVG meet-boxed viewport into SVG coordinates around CENTER
  const scale = Math.min(rect.width / VIEW_W, rect.height / VIEW_H);
  const renderedW = VIEW_W * scale;
  const renderedH = VIEW_H * scale;
  const offsetLeft = rect.left + (rect.width - renderedW) / 2;
  const offsetTop = rect.top + (rect.height - renderedH) / 2;
  const svgX = (params.clientX - offsetLeft) / scale;
  const svgY = (params.clientY - offsetTop) / scale;

  const worldX = (svgX - prevPanX - CENTER_X) / prevZoom + CENTER_X;
  const worldY = (svgY - prevPanY - CENTER_Y) / prevZoom + CENTER_Y;
  const nextPanX = svgX - CENTER_X - (worldX - CENTER_X) * nextZoom;
  const nextPanY = svgY - CENTER_Y - (worldY - CENTER_Y) * nextZoom;

  return {
    zoom: nextZoom,
    panX: Number(clamp(nextPanX, -900, 900).toFixed(2)),
    panY: Number(clamp(nextPanY, -620, 620).toFixed(2))
  };
}

export interface SpiderAgentMotionFrame {
  desiredHref: string;
  showCombatPose: boolean;
  effectiveMode: string;
  phaseLabel: string;
  dx: number;
  dy: number;
  rotDeg: number;
  scaleX: number;
  scaleY: number;
  shadowScaleX: number;
  vfxOpacity: number;
  afterimageOpacity: number;
  trailVx: number;
  trailVy: number;
  renderX: number;
  renderY: number;
  isDashing: boolean;
  working: boolean;
}

export interface SmoothMotionNodeLike {
  id: string;
  key?: string;
  type?: string;
  x: number;
  y: number;
  ninja?: ReturnType<typeof getNinjaBySlug>;
  [key: string]: unknown;
}

export interface ActiveDashLike {
  active?: boolean;
  landed?: boolean;
  agentId?: string;
  x: number;
  y: number;
  progress: number;
  facing: number;
  [key: string]: unknown;
}

export function buildSpiderAgentMotionStates(params: {
  visibleNodes: SmoothMotionNodeLike[];
  villageTime: number;
  villageMotionMode: 'auto' | 'idle' | 'run' | 'jump' | 'combat';
  spiderFlipped: boolean;
  reducedMotion: boolean;
  activeDash: ActiveDashLike | null | undefined;
}): Record<string, SpiderAgentMotionFrame> {
  const { visibleNodes, villageTime, villageMotionMode, spiderFlipped, reducedMotion, activeDash } = params;
  const out: Record<string, SpiderAgentMotionFrame> = {};

  for (const node of visibleNodes) {
    if (!node || node.type !== 'agent') continue;
    const ninja = node.ninja || getNinjaBySlug(node.key);
    const working = isNodeWorking(node);
    const isHub = node.id === 'agent:sannin';
    const dash = activeDash && activeDash.active && !activeDash.landed && activeDash.agentId === node.id ? activeDash : null;
    const isDashing = Boolean(dash);
    const renderX = dash ? dash.x : node.x;
    const renderY = dash ? dash.y : node.y;
    const nodePhaseOffset = ninja.id ? Number(ninja.id.slice(0, 2)) || 0 : 0;
    const showCombatPose = working || spiderFlipped || villageMotionMode === 'combat' || isDashing;

    if (villageMotionMode !== 'auto' || dash) {
      const effectiveMode = dash ? 'combat' : villageMotionMode;
      const kin = evaluateNinjaKinematics(effectiveMode, villageTime + nodePhaseOffset * 0.43, 0, 0, reducedMotion);
      const breath = evaluateBreathingMod(villageTime, nodePhaseOffset * 0.61, reducedMotion, working);
      const poseKey = dash ? resolveDashRunPoseKey(dash.progress) : kin.poseKey;
      out[node.id] = {
        desiredHref: resolveNinjaPoseUrl(ninja, poseKey),
        showCombatPose,
        effectiveMode,
        phaseLabel: dash ? 'Village Dash' : kin.phaseLabel,
        dx: dash ? 0 : kin.x * (isHub ? 20 : 16),
        dy: (dash ? 0 : -kin.y * (isHub ? 34 : 28)) + breath.offsetY,
        rotDeg: dash ? dash.facing * -8 : (-kin.rotZ * 180) / Math.PI,
        scaleX: (dash ? dash.facing : kin.facing) * kin.scaleX,
        scaleY: kin.scaleY * breath.scaleY,
        shadowScaleX: kin.shadowScaleX,
        vfxOpacity: working ? kin.vfxOpacity : kin.vfxOpacity * 0.7,
        afterimageOpacity: dash ? 0.42 : kin.afterimageOpacity * 0.42,
        trailVx: dash ? dash.facing * 18 : kin.vx * 6.5,
        trailVy: kin.vy * 4.5,
        renderX,
        renderY,
        isDashing,
        working
      };
    } else {
      const patrol = evaluateCourtyardPatrol({
        slug: ninja.slug || node.key || node.id,
        timeSec: villageTime,
        working,
        reducedMotion,
        isHub,
        formationMode: spiderFlipped ? 'combat' : 'auto'
      });
      out[node.id] = {
        desiredHref: resolveNinjaPoseUrl(ninja, patrol.poseKey),
        showCombatPose,
        effectiveMode: working || spiderFlipped ? 'combat' : (patrol.movingSpeed > 2 ? 'run' : 'idle'),
        phaseLabel: patrol.phaseLabel,
        dx: patrol.offsetX,
        dy: patrol.offsetY + patrol.bobY,
        rotDeg: patrol.leanDeg,
        scaleX: patrol.facing * patrol.turnScaleX * patrol.scaleX,
        scaleY: patrol.scaleY,
        shadowScaleX: working ? 1.0 : 0.96,
        vfxOpacity: working ? 0.85 : 0.56,
        afterimageOpacity: 0,
        trailVx: 0,
        trailVy: 0,
        renderX,
        renderY,
        isDashing: false,
        working
      };
    }
  }
  return out;
}
