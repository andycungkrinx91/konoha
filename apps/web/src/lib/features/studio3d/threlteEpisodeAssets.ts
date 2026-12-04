/**
 * Asset, parallax backdrop plate, deterministic subtitle cue normalization,
 * and recursive Three.js GPU tree disposal helpers for Threlte episodes.
 */
import type * as THREE from 'three';

export interface BackdropPlateSpec {
  id: string;
  url: string;
  z: number;
  width: number;
  height: number;
  x?: number;
  y?: number;
  parallaxFactor: number;
  opacity?: number;
}

export interface SubtitleCueSpec {
  id?: string;
  speaker?: string;
  text: string;
  startSec: number;
  endSec: number;
}

export interface ActiveSubtitleState {
  speaker?: string;
  text: string;
}

export interface NormalizedMotionCue {
  id: string;
  actor: string;
  motion: string;
  startSec: number;
  endSec: number;
}

export interface SliceableCameraKeyframe {
  frame?: number;
  position: [number, number, number];
  target: [number, number, number];
  dutchDeg?: number;
  fov?: number;
}

export interface SliceableCameraRail {
  keyframes: SliceableCameraKeyframe[];
  easing?: 'linear' | 'quintic';
  dutchDeg?: number;
  fov?: number;
  trauma?: number;
}

const HIGH_ENERGY_CUE_RE = /(impact|clash|strike|explosion|flash|burst|shatter|smash|finisher|ult)/i;

export function mapLightHintToPresetId(rawLight: unknown): 'studio' | 'anime-cel' | 'sunset' | 'cyberpunk' {
  const s = String(rawLight || '').trim().toLowerCase();
  if (s === 'studio' || s === 'anime-cel' || s === 'sunset' || s === 'cyberpunk') return s;
  if (/(sunset|golden|warm|candle|lamp|dusk|autumn|amber|study|hearth)/.test(s)) return 'sunset';
  if (/(cyber|neon|night|midnight|moon|rain|storm|noir)/.test(s)) return 'cyberpunk';
  if (/(day|morning|bright|cel|anime|spring|sakura|meadow|outdoor|village)/.test(s)) return 'anime-cel';
  return 'studio';
}

export function extractExplicitImpactFrames(spec: Record<string, unknown>, fps: number): number[] {
  const out = new Set<number>();
  if (Array.isArray(spec.impactFrames)) {
    for (const f of spec.impactFrames) {
      const n = Math.round(Number(f));
      if (Number.isFinite(n) && n >= 0) out.add(n);
    }
  }
  const cueLists = [spec.cues, spec.motionCues];
  for (const list of cueLists) {
    if (!Array.isArray(list)) continue;
    for (const cue of list) {
      if (!cue || typeof cue !== 'object') continue;
      const c = cue as Record<string, unknown>;
      const tag = `${c.type || ''} ${c.kind || ''} ${c.action || ''} ${c.motion || ''} ${c.label || ''}`;
      const isImpact = Boolean(c.impactFlash || c.flash || c.highEnergy) || HIGH_ENERGY_CUE_RE.test(tag);
      if (!isImpact) continue;
      if (Number.isFinite(Number(c.frame))) {
        out.add(Math.max(0, Math.round(Number(c.frame))));
      } else if (Number.isFinite(Number(c.time ?? c.t ?? c.at ?? c.startSec))) {
        const sec = Number(c.time ?? c.t ?? c.at ?? c.startSec);
        if (sec >= 0) out.add(Math.round(sec * fps));
      }
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

export function resolveExplicitStageMode(
  rawStage: unknown,
  stageCfg: Record<string, unknown> = {}
): 'sprite' | 'art' | undefined {
  const candidate = String(rawStage ?? stageCfg.stage ?? stageCfg.engine ?? '').trim().toLowerCase();
  if (candidate === 'sprite' || candidate === 'art') return candidate;
  return undefined;
}

export function normalizeEpisodeMotionCues(rawCues: unknown, fps = 24): NormalizedMotionCue[] {
  if (!Array.isArray(rawCues) || rawCues.length === 0) return [];
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  const out: NormalizedMotionCue[] = [];
  for (let i = 0; i < rawCues.length; i += 1) {
    const entry = rawCues[i];
    if (!entry || typeof entry !== 'object') continue;
    const c = entry as Record<string, unknown>;
    const actor = String(c.actor || '').trim();
    const motion = String(c.motion || '').trim();
    if (!actor || !motion) continue;
    let startSec = Number(c.startSec ?? c.start ?? c.a ?? c.time ?? c.t);
    if (!Number.isFinite(startSec) && Number.isFinite(Number(c.startFrame ?? c.frame))) {
      startSec = Number(c.startFrame ?? c.frame) / safeFps;
    }
    if (!Number.isFinite(startSec) || startSec < 0) startSec = 0;
    let endSec = Number(c.endSec ?? c.end ?? c.b);
    if (!Number.isFinite(endSec) && Number.isFinite(Number(c.endFrame))) {
      endSec = Number(c.endFrame) / safeFps;
    }
    if (!Number.isFinite(endSec) || endSec <= startSec) {
      endSec = startSec + 2.0;
    }
    out.push({
      id: c.id ? String(c.id) : `mc-${i}`,
      actor,
      motion,
      startSec,
      endSec
    });
  }
  return out;
}

function interpolateKeyVec3(
  points: ReadonlyArray<readonly [number, number, number]>,
  u: number,
  fallback: [number, number, number]
): [number, number, number] {
  if (!points.length) return fallback;
  if (points.length === 1) return [points[0][0], points[0][1], points[0][2]];
  const scaled = Math.max(0, Math.min(1, u)) * (points.length - 1);
  const idx = Math.min(points.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const a = points[idx];
  const b = points[idx + 1];
  return [
    a[0] + (b[0] - a[0]) * frac,
    a[1] + (b[1] - a[1]) * frac,
    a[2] + (b[2] - a[2]) * frac
  ];
}

function interpolateKeyNum(values: readonly number[], u: number, fallback: number): number {
  if (!values.length) return fallback;
  if (values.length === 1) return values[0];
  const scaled = Math.max(0, Math.min(1, u)) * (values.length - 1);
  const idx = Math.min(values.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  return values[idx] + (values[idx + 1] - values[idx]) * frac;
}

/**
 * Slices a StorySpecV4 episode-level cameraRail into a per-shot [startSec, endSec] rail
 * so every shot receives its own progressive dolly, pan, dutch tilt, and FOV arc.
 */
export function sliceCameraRailForShot(
  rawRail: unknown,
  startSec: number,
  endSec: number,
  durationSec: number
): SliceableCameraRail | undefined {
  if (!rawRail || typeof rawRail !== 'object') return undefined;
  const rail = rawRail as {
    keyframes?: Array<{
      position?: readonly number[];
      target?: readonly number[];
      dutchDeg?: number;
      fov?: number;
    }>;
    easing?: 'linear' | 'quintic';
    dutchDeg?: number;
    fov?: number;
    trauma?: number;
  };
  const kfs = Array.isArray(rail.keyframes) ? rail.keyframes : [];
  if (kfs.length < 2) return undefined;

  const positions = kfs.map((k): [number, number, number] => [
    Number(k?.position?.[0]) || 0,
    Number(k?.position?.[1]) || 1.32,
    Number(k?.position?.[2]) || 6.0
  ]);
  const targets = kfs.map((k): [number, number, number] => [
    Number(k?.target?.[0]) || 0,
    Number(k?.target?.[1]) || 0.94,
    Number(k?.target?.[2]) || 0
  ]);
  const dutches = kfs.map((k) => Number.isFinite(Number(k?.dutchDeg)) ? Number(k.dutchDeg) : (Number(rail.dutchDeg) || 0));
  const fovs = kfs.map((k) => Number.isFinite(Number(k?.fov)) ? Number(k.fov) : (Number(rail.fov) || 42));

  const safeDur = Math.max(0.01, durationSec || 1);
  const uStart = Math.max(0, Math.min(1, startSec / safeDur));
  const uEnd = Math.max(uStart + 0.01, Math.min(1, endSec / safeDur));
  const uMid = (uStart + uEnd) * 0.5;

  return {
    easing: rail.easing === 'quintic' ? 'quintic' : 'linear',
    dutchDeg: Number(rail.dutchDeg) || 0,
    fov: Number(rail.fov) || 42,
    trauma: Number.isFinite(Number(rail.trauma)) ? Number(rail.trauma) : undefined,
    keyframes: [uStart, uMid, uEnd].map((u) => ({
      position: interpolateKeyVec3(positions, u, [0, 1.32, 6.0]),
      target: interpolateKeyVec3(targets, u, [0, 0.94, 0]),
      dutchDeg: interpolateKeyNum(dutches, u, 0),
      fov: interpolateKeyNum(fovs, u, 42)
    }))
  };
}

export function normalizeAssetUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeBackdropPlates(rawPlates: unknown): BackdropPlateSpec[] {
  if (!Array.isArray(rawPlates) || rawPlates.length === 0) return [];
  const out: BackdropPlateSpec[] = [];
  for (let idx = 0; idx < rawPlates.length; idx++) {
    const entry = rawPlates[idx];
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const url = normalizeAssetUrl(obj.url ?? obj.src ?? obj.imageUrl);
    if (!url) continue;
    const z = Number.isFinite(Number(obj.z)) ? Number(obj.z) : -24 - idx * 6;
    const width = Number.isFinite(Number(obj.width)) && Number(obj.width) > 0 ? Number(obj.width) : 22;
    const height = Number.isFinite(Number(obj.height)) && Number(obj.height) > 0 ? Number(obj.height) : 12;
    const x = Number.isFinite(Number(obj.x)) ? Number(obj.x) : 0;
    const y = Number.isFinite(Number(obj.y)) ? Number(obj.y) : 1.2;
    const parallaxFactor = Number.isFinite(Number(obj.parallaxFactor))
      ? Number(obj.parallaxFactor)
      : Number((0.15 + idx * 0.08).toFixed(3));
    const opacity = Number.isFinite(Number(obj.opacity))
      ? Math.max(0, Math.min(1, Number(obj.opacity)))
      : 1;
    out.push({
      id: String(obj.id || `plate-${idx}`),
      url,
      z,
      width,
      height,
      x,
      y,
      parallaxFactor,
      opacity
    });
  }
  return out;
}

export function normalizeSubtitleCues(rawCues: unknown, fps = 24): SubtitleCueSpec[] {
  if (!Array.isArray(rawCues) || rawCues.length === 0) return [];
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24;
  const out: SubtitleCueSpec[] = [];
  for (let idx = 0; idx < rawCues.length; idx++) {
    const entry = rawCues[idx];
    if (!entry || typeof entry !== 'object') continue;
    const c = entry as Record<string, unknown>;
    const rawText = c.subtitle ?? c.text ?? c.line ?? c.dialogue;
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!text) continue;

    let startSec = Number(c.startSec ?? c.start ?? c.a ?? c.time ?? c.t);
    if (!Number.isFinite(startSec) && Number.isFinite(Number(c.startFrame ?? c.frame))) {
      startSec = Number(c.startFrame ?? c.frame) / safeFps;
    }
    if (!Number.isFinite(startSec) || startSec < 0) startSec = 0;

    let endSec = Number(c.endSec ?? c.end ?? c.b);
    if (!Number.isFinite(endSec) && Number.isFinite(Number(c.endFrame))) {
      endSec = Number(c.endFrame) / safeFps;
    }
    if (!Number.isFinite(endSec) && Number.isFinite(Number(c.durationSec ?? c.duration))) {
      endSec = startSec + Math.max(0.1, Number(c.durationSec ?? c.duration));
    }
    if (!Number.isFinite(endSec) || endSec <= startSec) {
      endSec = startSec + 2.5;
    }

    const rawSpeaker = c.speaker ?? c.character ?? c.name;
    const speaker = typeof rawSpeaker === 'string' && rawSpeaker.trim() ? rawSpeaker.trim() : undefined;

    out.push({
      id: c.id ? String(c.id) : `cue-${idx}`,
      speaker,
      text,
      startSec,
      endSec
    });
  }
  return out.sort((a, b) => (a.startSec - b.startSec) || (a.endSec - b.endSec));
}

export function evaluateActiveSubtitle(
  cues: SubtitleCueSpec[] | undefined,
  timeSec: number
): ActiveSubtitleState | null {
  if (!Array.isArray(cues) || cues.length === 0 || !Number.isFinite(timeSec)) return null;
  for (const cue of cues) {
    if (timeSec >= cue.startSec && timeSec < cue.endSec) {
      return cue.speaker ? { speaker: cue.speaker, text: cue.text } : { text: cue.text };
    }
  }
  return null;
}

const PBR_TEXTURE_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'alphaMap'
] as const;

interface DisposableResource {
  dispose?: () => void;
  [key: string]: unknown;
}

function disposeMaterialResource(mat: DisposableResource | null | undefined, sharedResources: Set<unknown>): void {
  if (!mat || sharedResources.has(mat)) return;
  for (const slot of PBR_TEXTURE_SLOTS) {
    const tex = mat[slot] as DisposableResource | null | undefined;
    if (tex && !sharedResources.has(tex) && typeof tex.dispose === 'function') {
      tex.dispose();
    }
  }
  if (typeof mat.dispose === 'function') {
    mat.dispose();
  }
}

/**
 * Recursively disposes geometries, original/toon materials, and all PBR texture maps
 * in a Three.js object subtree while skipping shared scene singletons.
 */
export function disposeObjectTree(
  root: THREE.Object3D | null | undefined,
  sharedResources: Set<unknown> = new Set()
): void {
  if (!root) return;
  root.traverse((obj: THREE.Object3D) => {
    const meshObj = obj as THREE.Object3D & { geometry?: DisposableResource; material?: unknown };
    if (meshObj.geometry && !sharedResources.has(meshObj.geometry) && typeof meshObj.geometry.dispose === 'function') {
      meshObj.geometry.dispose();
    }
    const mats: DisposableResource[] = [];
    const collect = (m: unknown) => {
      if (!m) return;
      if (Array.isArray(m)) mats.push(...(m as DisposableResource[]));
      else mats.push(m as DisposableResource);
    };
    collect(meshObj.material);
    collect(obj.userData?.__origMaterial);
    collect(obj.userData?.__toonMaterial);

    const seen = new Set<DisposableResource>();
    for (const m of mats) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      disposeMaterialResource(m, sharedResources);
    }
  });
}
