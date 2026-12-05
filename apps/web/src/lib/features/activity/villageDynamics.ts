/**
 * Deterministic dynamics engine for the Konoha Night Mission Agent Village.
 * Handles physical ground dash/walk interpolation with 1-second fading trails,
 * landing micro screen-shake, token-saved particle bursts, environmental micro-motion
 * (tree sway, drifting dust/grass motes, lamp flicker), and smooth camera framing.
 */

import { VIEW_W, VIEW_H, CENTER_X, CENTER_Y } from './spiderLayout.ts';

export const DASH_DURATION_SEC = 0.5;
export const TRAIL_DURATION_SEC = 1.0;
export const LANDING_SHAKE_DURATION_SEC = 0.28;
export const LANDING_SHAKE_AMPLITUDE_PX = 3.2;
export const FOCUS_ZOOM_LEVEL = 1.65;
export const IDLE_BREATH_PERIOD_SEC = 3.0;
export const BLINK_PERIOD_SEC = 5.0;
export const LANDING_DUST_LIFE_SEC = 0.48;

export interface Point2D { x: number; y: number; }
export interface ScreenShakeState { startedAt: number; durationSec: number; amplitudePx: number; }
export interface ScreenShakeSample { x: number; y: number; active: boolean; }
export interface CameraTarget { zoom: number; panX: number; panY: number; }
export interface LandingDustParticle {
  id: string; x: number; y: number; vx: number; vy: number; createdAt: number; lifeSec: number; radius: number;
}

export interface AgentDashTransition {
  agentId: string;
  agentKey: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  startedAt: number;
  durationSec: number;
  tone: string;
  landed: boolean;
}

export interface DashTrailSample {
  id: string;
  agentId: string;
  x: number;
  y: number;
  createdAt: number;
  tone: string;
  radius: number;
}

export interface TokenBurstParticle {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  createdAt: number;
  lifeSec: number;
  radius: number;
  color: string;
}

export interface TokenBurstCallout {
  id: string;
  x: number;
  y: number;
  delta: number;
  createdAt: number;
  lifeSec: number;
}

export interface AmbientMoteSeed {
  id: number;
  baseX: number;
  baseY: number;
  speedX: number;
  speedY: number;
  bobAmp: number;
  bobFreq: number;
  phase: number;
  radius: number;
  kind: 'dust' | 'grass';
  baseOpacity: number;
}

export interface AmbientMoteFrame {
  id: number;
  x: number;
  y: number;
  radius: number;
  opacity: number;
  rotationDeg: number;
  kind: 'dust' | 'grass';
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function easeOutCubic(t: number): number {
  const u = clamp(t, 0, 1);
  return 1 - Math.pow(1 - u, 3);
}

export function createAgentDash(params: {
  agentId: string;
  agentKey: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  nowSec: number;
  tone?: string;
  durationSec?: number;
}): AgentDashTransition | null {
  const dist = Math.hypot(params.toX - params.fromX, params.toY - params.fromY);
  if (!Number.isFinite(dist) || dist < 6) return null;
  const safeDuration = Math.max(0.25, Math.min(1.4, params.durationSec ?? DASH_DURATION_SEC));
  return {
    agentId: params.agentId,
    agentKey: params.agentKey,
    fromX: params.fromX,
    fromY: params.fromY,
    toX: params.toX,
    toY: params.toY,
    startedAt: Number.isFinite(params.nowSec) ? params.nowSec : 0,
    durationSec: safeDuration,
    tone: params.tone || 'var(--theme-grad-1)',
    landed: false
  };
}

export function evaluateAgentDash(
  dash: AgentDashTransition | null | undefined,
  nowSec: number,
  reducedMotion = false
): {
  x: number;
  y: number;
  progress: number;
  facing: number;
  active: boolean;
  justLanded: boolean;
} {
  if (!dash) {
    return { x: CENTER_X, y: CENTER_Y, progress: 1, facing: 1, active: false, justLanded: false };
  }
  const dx = dash.toX - dash.fromX;
  const facing = dx >= 0 ? 1 : -1;
  if (reducedMotion || dash.durationSec <= 0 || dash.landed) {
    return {
      x: dash.toX,
      y: dash.toY,
      progress: 1,
      facing,
      active: false,
      justLanded: !dash.landed
    };
  }
  const elapsed = Math.max(0, (Number.isFinite(nowSec) ? nowSec : 0) - dash.startedAt);
  const rawProgress = clamp(elapsed / dash.durationSec, 0, 1);
  const eased = easeOutCubic(rawProgress);
  const arcLift = Math.sin(rawProgress * Math.PI) * Math.min(34, Math.hypot(dx, dash.toY - dash.fromY) * 0.14);
  const x = dash.fromX + dx * eased;
  const y = dash.fromY + (dash.toY - dash.fromY) * eased - arcLift;
  const landedNow = rawProgress >= 1;
  return {
    x,
    y,
    progress: rawProgress,
    facing,
    active: !landedNow,
    justLanded: landedNow && !dash.landed
  };
}

export function pruneAndFadeTrail(
  samples: DashTrailSample[],
  nowSec: number,
  ttlSec = TRAIL_DURATION_SEC
): Array<DashTrailSample & { opacity: number; ageSec: number }> {
  if (!Array.isArray(samples) || samples.length === 0) return [];
  const safeNow = Number.isFinite(nowSec) ? nowSec : 0;
  const safeTtl = Math.max(0.1, Number.isFinite(ttlSec) ? ttlSec : TRAIL_DURATION_SEC);
  const out: Array<DashTrailSample & { opacity: number; ageSec: number }> = [];
  for (const s of samples) {
    const ageSec = safeNow - s.createdAt;
    if (ageSec < 0 || ageSec >= safeTtl) continue;
    const ratio = 1 - ageSec / safeTtl;
    out.push({
      ...s,
      ageSec,
      opacity: Number((ratio * ratio * 0.85).toFixed(3))
    });
  }
  return out;
}

export function triggerLandingShake(
  nowSec: number,
  amplitudePx = LANDING_SHAKE_AMPLITUDE_PX,
  durationSec = LANDING_SHAKE_DURATION_SEC
): ScreenShakeState {
  return {
    startedAt: Number.isFinite(nowSec) ? nowSec : 0,
    durationSec: Math.max(0.08, Math.min(0.6, durationSec)),
    amplitudePx: Math.max(0.5, Math.min(8, amplitudePx))
  };
}

export function evaluateScreenShake(
  shake: ScreenShakeState | null | undefined,
  nowSec: number,
  reducedMotion = false
): ScreenShakeSample {
  if (!shake || reducedMotion) return { x: 0, y: 0, active: false };
  const elapsed = (Number.isFinite(nowSec) ? nowSec : 0) - shake.startedAt;
  if (elapsed < 0 || elapsed >= shake.durationSec) {
    return { x: 0, y: 0, active: false };
  }
  const progress = elapsed / shake.durationSec;
  const decay = Math.pow(1 - progress, 2);
  const x = Math.sin(elapsed * 58) * shake.amplitudePx * decay;
  const y = Math.cos(elapsed * 47) * shake.amplitudePx * 0.72 * decay;
  return {
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
    active: true
  };
}

const BURST_COLORS = ['#fbbf24', '#38bdf8', '#34d399', '#fde68a', '#f59e0b'];

export function createTokenBurst(params: {
  x: number;
  y: number;
  delta: number;
  nowSec: number;
  seq?: number;
  reducedMotion?: boolean;
}): { particles: TokenBurstParticle[]; callout: TokenBurstCallout | null } {
  const safeDelta = Math.floor(Number(params.delta) || 0);
  if (safeDelta <= 0) return { particles: [], callout: null };
  const safeNow = Number.isFinite(params.nowSec) ? params.nowSec : 0;
  const seq = Number.isFinite(params.seq) ? Number(params.seq) : 0;

  const callout: TokenBurstCallout = {
    id: `tok-callout-${seq}-${Math.round(safeNow * 1000)}`,
    x: params.x,
    y: params.y - 34,
    delta: safeDelta,
    createdAt: safeNow,
    lifeSec: 1.45
  };

  if (params.reducedMotion) {
    return { particles: [], callout };
  }

  const count = Math.min(18, Math.max(10, 10 + Math.floor(Math.log10(safeDelta + 1) * 2)));
  const particles: TokenBurstParticle[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = ((i / count) * Math.PI * 2) + ((seq % 7) * 0.21);
    const speed = 42 + ((i * 29 + seq * 13) % 58);
    particles.push({
      id: `tok-p-${seq}-${i}-${Math.round(safeNow * 1000)}`,
      x: params.x,
      y: params.y - 8,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed * 0.72 - 36,
      createdAt: safeNow,
      lifeSec: 0.9 + ((i % 4) * 0.12),
      radius: 2.2 + ((i % 3) * 0.9),
      color: BURST_COLORS[i % BURST_COLORS.length]
    });
  }

  return { particles, callout };
}

export function evaluateTokenParticles(
  particles: TokenBurstParticle[],
  nowSec: number
): Array<{ id: string; x: number; y: number; radius: number; opacity: number; color: string }> {
  if (!Array.isArray(particles) || particles.length === 0) return [];
  const safeNow = Number.isFinite(nowSec) ? nowSec : 0;
  const out: Array<{ id: string; x: number; y: number; radius: number; opacity: number; color: string }> = [];
  for (const p of particles) {
    const age = safeNow - p.createdAt;
    if (age < 0 || age >= p.lifeSec) continue;
    const t = age / p.lifeSec;
    const drag = 1 - t * 0.42;
    const x = p.x + p.vx * age * drag;
    const y = p.y + p.vy * age * drag + 44 * age * age;
    const opacity = Number(Math.max(0, 1 - t * t).toFixed(3));
    const radius = Number(Math.max(0.8, p.radius * (1 - t * 0.45)).toFixed(2));
    out.push({ id: p.id, x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), radius, opacity, color: p.color });
  }
  return out;
}

export function evaluateTokenCallouts(
  callouts: TokenBurstCallout[],
  nowSec: number
): Array<{ id: string; x: number; y: number; delta: number; opacity: number }> {
  if (!Array.isArray(callouts) || callouts.length === 0) return [];
  const safeNow = Number.isFinite(nowSec) ? nowSec : 0;
  const out: Array<{ id: string; x: number; y: number; delta: number; opacity: number }> = [];
  for (const c of callouts) {
    const age = safeNow - c.createdAt;
    if (age < 0 || age >= c.lifeSec) continue;
    const t = age / c.lifeSec;
    const y = c.y - easeOutCubic(t) * 34;
    const opacity = t < 0.15 ? t / 0.15 : Math.max(0, 1 - (t - 0.15) / 0.85);
    out.push({
      id: c.id,
      x: Number(c.x.toFixed(1)),
      y: Number(y.toFixed(1)),
      delta: c.delta,
      opacity: Number(opacity.toFixed(3))
    });
  }
  return out;
}

export function evaluateTreeSwayDeg(timeSec: number, seedIndex: number, reducedMotion = false): number {
  if (reducedMotion || !Number.isFinite(timeSec)) return 0;
  const phase = seedIndex * 1.37;
  const deg = Math.sin(timeSec * 0.85 + phase) * 0.92 + Math.sin(timeSec * 1.9 + phase * 1.4) * 0.24;
  return Number(clamp(deg, -1.25, 1.25).toFixed(3));
}

export function evaluateLampFlicker(timeSec: number, seedIndex: number, reducedMotion = false): number {
  if (reducedMotion || !Number.isFinite(timeSec)) return 0.92;
  const phase = seedIndex * 2.13;
  const wave =
    0.88 +
    Math.sin(timeSec * 4.6 + phase) * 0.065 +
    Math.sin(timeSec * 11.3 + phase * 1.9) * 0.035 +
    Math.cos(timeSec * 17.9 + phase * 0.7) * 0.02;
  return Number(clamp(wave, 0.72, 1.0).toFixed(3));
}

export function createAmbientMoteSeeds(count = 22): AmbientMoteSeed[] {
  const safeCount = Math.max(0, Math.min(48, Math.floor(count)));
  const seeds: AmbientMoteSeed[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    const h1 = ((i * 73 + 19) % 97) / 97;
    const h2 = ((i * 41 + 37) % 89) / 89;
    const h3 = ((i * 29 + 11) % 53) / 53;
    const isGrass = i % 3 === 0;
    seeds.push({
      id: i,
      baseX: Math.round(h1 * VIEW_W),
      baseY: Math.round(70 + h2 * (VIEW_H - 110)),
      speedX: isGrass ? 10 + h3 * 14 : 4 + h3 * 8,
      speedY: isGrass ? 2.5 - h1 * 5 : -3.5 - h2 * 4.5,
      bobAmp: isGrass ? 7 + h2 * 8 : 5 + h1 * 7,
      bobFreq: 0.65 + h3 * 0.85,
      phase: i * 0.91,
      radius: isGrass ? 2.6 + h3 * 1.6 : 1.3 + h3 * 1.4,
      kind: isGrass ? 'grass' : 'dust',
      baseOpacity: isGrass ? 0.24 + h2 * 0.18 : 0.18 + h1 * 0.24
    });
  }
  return seeds;
}

export function evaluateAmbientMotes(
  seeds: AmbientMoteSeed[],
  timeSec: number,
  reducedMotion = false
): AmbientMoteFrame[] {
  if (!Array.isArray(seeds) || seeds.length === 0) return [];
  const t = reducedMotion || !Number.isFinite(timeSec) ? 0 : Math.max(0, timeSec);
  const wrapW = VIEW_W + 120;
  const wrapH = VIEW_H + 80;
  return seeds.map((s) => {
    const rawX = (s.baseX + t * s.speedX + 60) % wrapW;
    const rawY = (s.baseY + t * s.speedY + 40) % wrapH;
    const x = (rawX < 0 ? rawX + wrapW : rawX) - 60;
    const y = (rawY < 0 ? rawY + wrapH : rawY) - 40 + Math.sin(t * s.bobFreq + s.phase) * s.bobAmp;
    const twinkle = reducedMotion ? 1 : 0.7 + 0.3 * Math.sin(t * 1.8 + s.phase * 1.3);
    const rotationDeg = s.kind === 'grass' ? Math.sin(t * 1.4 + s.phase) * 28 : 0;
    return {
      id: s.id,
      x: Number(x.toFixed(1)),
      y: Number(y.toFixed(1)),
      radius: s.radius,
      opacity: Number((s.baseOpacity * twinkle).toFixed(3)),
      rotationDeg: Number(rotationDeg.toFixed(1)),
      kind: s.kind
    };
  });
}

export function computeNodeCameraTarget(
  node: Point2D | null | undefined,
  options?: { zoom?: number; offsetLeftPx?: number }
): CameraTarget {
  if (!node || !Number.isFinite(node.x) || !Number.isFinite(node.y)) {
    return { zoom: 1, panX: 0, panY: 0 };
  }
  const zoom = clamp(options?.zoom ?? FOCUS_ZOOM_LEVEL, 1.15, 2.4);
  const offsetLeft = Number.isFinite(options?.offsetLeftPx) ? Number(options?.offsetLeftPx) : 0;
  const panX = Number(((CENTER_X - node.x) * zoom - offsetLeft).toFixed(1));
  const panY = Number(((CENTER_Y - node.y) * zoom).toFixed(1));
  return { zoom, panX, panY };
}

export function createLandingDustPuff(params: {
  x: number;
  y: number;
  nowSec: number;
  seq?: number;
  reducedMotion?: boolean;
}): LandingDustParticle[] {
  if (params.reducedMotion || !Number.isFinite(params.x) || !Number.isFinite(params.y)) return [];
  const safeNow = Number.isFinite(params.nowSec) ? params.nowSec : 0;
  const seq = Number.isFinite(params.seq) ? Number(params.seq) : 0;
  const out: LandingDustParticle[] = [];
  for (let i = 0; i < 8; i += 1) {
    const dir = i < 4 ? -1 : 1;
    const lane = i % 4;
    out.push({
      id: `dust-puff-${seq}-${i}-${Math.round(safeNow * 1000)}`,
      x: params.x + dir * (6 + lane * 4),
      y: params.y + 18 + (lane % 2 === 0 ? 1 : -2),
      vx: dir * (28 + lane * 14),
      vy: -(10 + (lane % 3) * 7),
      createdAt: safeNow,
      lifeSec: LANDING_DUST_LIFE_SEC,
      radius: 4.2 + (lane % 3) * 1.4
    });
  }
  return out;
}

export function resolveDashRunPoseKey(progress: number): 'walk' | 'dash' {
  const p = clamp(progress, 0, 1);
  return (p < 0.22 || (p >= 0.48 && p < 0.7)) ? 'walk' : 'dash';
}

export function evaluateLandingDustPuffs(
  particles: LandingDustParticle[],
  nowSec: number
): Array<{ id: string; x: number; y: number; radius: number; opacity: number }> {
  if (!Array.isArray(particles) || particles.length === 0) return [];
  const safeNow = Number.isFinite(nowSec) ? nowSec : 0;
  const out: Array<{ id: string; x: number; y: number; radius: number; opacity: number }> = [];
  for (const p of particles) {
    const age = safeNow - p.createdAt;
    if (age < 0 || age >= p.lifeSec) continue;
    const t = age / p.lifeSec;
    const eased = easeOutCubic(t);
    out.push({
      id: p.id,
      x: Number((p.x + p.vx * eased * p.lifeSec).toFixed(1)),
      y: Number((p.y + p.vy * eased * p.lifeSec).toFixed(1)),
      radius: Number((p.radius * (1 + eased * 0.7)).toFixed(2)),
      opacity: Number(Math.max(0, (1 - t) * 0.62).toFixed(3))
    });
  }
  return out;
}

export function evaluateBlinkState(
  timeSec: number,
  phaseOffset: number,
  reducedMotion = false
): { blinking: boolean; opacity: number } {
  if (reducedMotion || !Number.isFinite(timeSec)) return { blinking: false, opacity: 0 };
  const raw = (((timeSec + phaseOffset) % BLINK_PERIOD_SEC) + BLINK_PERIOD_SEC) % BLINK_PERIOD_SEC;
  const u = raw / BLINK_PERIOD_SEC;
  if (u >= 0.94 && u < 0.97) {
    const local = Math.sin(((u - 0.94) / 0.03) * Math.PI);
    return { blinking: true, opacity: Number((local * 0.72).toFixed(3)) };
  }
  return { blinking: false, opacity: 0 };
}

export function evaluateFootDustOrbit(
  timeSec: number,
  phaseOffset: number,
  reducedMotion = false
): Array<{ id: number; x: number; y: number; radius: number; opacity: number }> {
  if (reducedMotion || !Number.isFinite(timeSec)) return [];
  const out: Array<{ id: number; x: number; y: number; radius: number; opacity: number }> = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = timeSec * 2.4 + phaseOffset + (i / 6) * Math.PI * 2;
    const depth = (Math.sin(angle) + 1) * 0.5;
    out.push({
      id: i,
      x: Number((Math.cos(angle) * 34).toFixed(1)),
      y: Number((18 + Math.sin(angle) * 10).toFixed(1)),
      radius: Number((1.6 + depth * 1.4).toFixed(2)),
      opacity: Number((0.18 + depth * 0.34).toFixed(3))
    });
  }
  return out;
}

export function evaluateBreathingMod(
  timeSec: number,
  phaseOffset: number,
  reducedMotion = false,
  isWorking = false
): {
  scaleY: number;
  offsetY: number;
} {
  if (reducedMotion || !Number.isFinite(timeSec)) {
    return { scaleY: 1, offsetY: 0 };
  }
  if (isWorking) {
    const fastPhase = ((timeSec + phaseOffset) * Math.PI * 2) / 1.15;
    const bounce = Math.abs(Math.sin(fastPhase * 0.5));
    const stretch = 0.5 - 0.5 * Math.cos(fastPhase);
    return {
      scaleY: Number((0.99 + stretch * 0.055).toFixed(4)),
      offsetY: Number((-bounce * 5.2).toFixed(2))
    };
  }
  const idleWave01 = 0.5 - 0.5 * Math.cos(((timeSec + phaseOffset) * Math.PI * 2) / IDLE_BREATH_PERIOD_SEC);
  return {
    scaleY: Number((1 + idleWave01 * 0.03).toFixed(4)),
    offsetY: Number((-idleWave01 * 1.1).toFixed(2))
  };
}

export interface SnapshotDynamicsTracker {
  lastActiveAgentId: string | null;
  lastTokensSaved: number | null;
  lastNodeTokens: Map<string, number>;
}

export function createSnapshotDynamicsTracker(): SnapshotDynamicsTracker {
  return {
    lastActiveAgentId: null,
    lastTokensSaved: null,
    lastNodeTokens: new Map()
  };
}

export interface DynamicsNodeLike extends Point2D {
  id: string;
  type?: string;
  tokens_saved?: number;
  [key: string]: unknown;
}

export function detectSnapshotDynamicsUpdate<T extends DynamicsNodeLike>(params: {
  tracker: SnapshotDynamicsTracker;
  nodes: T[];
  nodeById: Map<string, T>;
  totalTokensSaved: number;
  isWorking: (node: T) => boolean;
}): {
  dashFrom: T | null;
  dashTo: T | null;
  tokenDelta: number;
  burstOrigin: Point2D;
} {
  const { tracker, nodes, nodeById, totalTokensSaved, isWorking } = params;
  const workingAgents = nodes.filter((n) => n?.type === 'agent' && isWorking(n));
  const primaryWorking = workingAgents.find((n) => n.id !== 'agent:sannin') || workingAgents[0] || null;

  let dashFrom: T | null = null;
  let dashTo: T | null = null;
  if (primaryWorking) {
    if (tracker.lastActiveAgentId && tracker.lastActiveAgentId !== primaryWorking.id) {
      dashFrom = nodeById.get(tracker.lastActiveAgentId) || nodeById.get('agent:sannin') || null;
      dashTo = primaryWorking;
    } else if (!tracker.lastActiveAgentId && primaryWorking.id !== 'agent:sannin') {
      dashFrom = nodeById.get('agent:sannin') || null;
      dashTo = primaryWorking;
    }
    tracker.lastActiveAgentId = primaryWorking.id;
  }

  let tokenDelta = 0;
  let burstOrigin: Point2D = primaryWorking || nodeById.get('agent:sannin') || { x: CENTER_X, y: CENTER_Y };
  const safeTotal = Number(totalTokensSaved || 0);
  if (tracker.lastTokensSaved !== null && safeTotal > tracker.lastTokensSaved) {
    tokenDelta = safeTotal - tracker.lastTokensSaved;
    let bestDelta = 0;
    for (const n of nodes) {
      if (n?.type !== 'agent') continue;
      const prevTok = tracker.lastNodeTokens.get(n.id) ?? 0;
      const curTok = Number(n.tokens_saved || 0);
      if (curTok - prevTok > bestDelta) {
        bestDelta = curTok - prevTok;
        burstOrigin = { x: n.x, y: n.y };
      }
    }
  }

  tracker.lastTokensSaved = safeTotal;
  const nextMap = new Map<string, number>();
  for (const n of nodes) {
    if (n?.type === 'agent') nextMap.set(n.id, Number(n.tokens_saved || 0));
  }
  tracker.lastNodeTokens = nextMap;

  return { dashFrom, dashTo, tokenDelta, burstOrigin };
}

export function stepVillageDynamicsFrame(params: {
  villageTime: number;
  reducedMotion: boolean;
  currentDash: AgentDashTransition | null;
  dashTrailPool: DashTrailSample[];
  lastTrailSampleAt: number;
  trailSeq: number;
  tokenParticlePool: TokenBurstParticle[];
  tokenCalloutPool: TokenBurstCallout[];
  landingDustPool?: LandingDustParticle[];
}): {
  currentDash: AgentDashTransition | null;
  dashTrailPool: DashTrailSample[];
  lastTrailSampleAt: number;
  trailSeq: number;
  newShake: ScreenShakeState | null;
  tokenParticlePool: TokenBurstParticle[];
  tokenCalloutPool: TokenBurstCallout[];
  landingDustPool: LandingDustParticle[];
} {
  let { currentDash, dashTrailPool, lastTrailSampleAt, trailSeq, tokenParticlePool, tokenCalloutPool } = params;
  let landingDustPool = params.landingDustPool ? [...params.landingDustPool] : [];
  const { villageTime, reducedMotion } = params;
  let newShake: ScreenShakeState | null = null;

  if (currentDash && !currentDash.landed) {
    const evalDash = evaluateAgentDash(currentDash, villageTime, reducedMotion);
    if (!reducedMotion && evalDash.active && villageTime - lastTrailSampleAt >= 0.025) {
      lastTrailSampleAt = villageTime;
      trailSeq += 1;
      dashTrailPool = [
        ...dashTrailPool.filter((s) => villageTime - s.createdAt < 0.95).slice(-32),
        {
          id: `trail-${trailSeq}`,
          agentId: currentDash.agentId,
          x: evalDash.x,
          y: evalDash.y,
          createdAt: villageTime,
          tone: '#facc15',
          radius: 5.5
        }
      ];
    }
    if (evalDash.justLanded) {
      currentDash = { ...currentDash, landed: true };
      if (!reducedMotion) {
        newShake = triggerLandingShake(villageTime);
        const puff = createLandingDustPuff({
          x: currentDash.toX,
          y: currentDash.toY,
          nowSec: villageTime,
          seq: trailSeq + 1,
          reducedMotion
        });
        if (puff.length > 0) landingDustPool = [...landingDustPool.slice(-24), ...puff];
      }
    }
  }

  if (dashTrailPool.length > 0 && villageTime - dashTrailPool[0].createdAt > 1.0) {
    dashTrailPool = dashTrailPool.filter((s) => villageTime - s.createdAt < 0.95);
  }
  if (tokenParticlePool.length > 0 && villageTime - tokenParticlePool[0].createdAt > 1.8) {
    tokenParticlePool = tokenParticlePool.filter((p) => villageTime - p.createdAt < p.lifeSec);
  }
  if (tokenCalloutPool.length > 0 && villageTime - tokenCalloutPool[0].createdAt > 2.0) {
    tokenCalloutPool = tokenCalloutPool.filter((c) => villageTime - c.createdAt < c.lifeSec);
  }
  if (landingDustPool.length > 0 && villageTime - landingDustPool[0].createdAt > LANDING_DUST_LIFE_SEC + 0.1) {
    landingDustPool = landingDustPool.filter((d) => villageTime - d.createdAt < d.lifeSec);
  }

  return { currentDash, dashTrailPool, lastTrailSampleAt, trailSeq, newShake, tokenParticlePool, tokenCalloutPool, landingDustPool };
}


