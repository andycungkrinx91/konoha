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
