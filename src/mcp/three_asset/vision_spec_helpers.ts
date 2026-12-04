'use strict';

/**
 * Structural spec normalization and brief-component assembly helpers for vision_spec.
 */

import * as specBrief from './spec_brief';
import * as partLibrary from './part_library';
import * as dslParser from './dsl_parser';
import * as creatureSynthesizer from './creature_synthesizer';

const { detailParts } = partLibrary;

export interface VisionMaterialLike {
  type?: string;
  color?: string;
  roughness?: number;
  metalness?: number;
  emissive?: string;
  emissiveIntensity?: number;
  [key: string]: unknown;
}

export interface VisionSpecNode {
  name: string;
  part?: Record<string, unknown>;
  geometry: {
    type: string;
    params: Record<string, unknown>;
  };
  material: VisionMaterialLike;
  transform: {
    position: [number, number, number];
    rotation: [number, number, number];
    scale: [number, number, number];
  };
}

export interface SynthesisSpecLike {
  name?: string;
  archetype?: string;
  target_polycount?: number;
  background?: string | null;
  camera?: { position: [number, number, number]; fov: number; target: [number, number, number] };
  lights?: Array<{ type: string; color: string; intensity: number; position?: [number, number, number] }>;
  style?: Record<string, unknown>;
  turnaround?: unknown;
  nodes?: VisionSpecNode[];
  __prompt?: unknown;
  [key: string]: unknown;
}

function degToRad(value: unknown): number {
  return typeof value === 'number' ? (value * Math.PI) / 180 : 0;
}

function toVec3(val: unknown, fallback: [number, number, number]): [number, number, number] {
  if (!Array.isArray(val) || val.length < 3) return fallback;
  return [Number(val[0]) || 0, Number(val[1]) || 0, Number(val[2]) || 0];
}

function normalizeRotation(rotation: unknown): [number, number, number] {
  if (!Array.isArray(rotation)) return [0, 0, 0];
  const nums = rotation.map((v) => (Math.abs(Number(v)) > Math.PI * 2 + 0.001 ? degToRad(v) : Number(v) || 0));
  return [nums[0] || 0, nums[1] || 0, nums[2] || 0];
}

function inferMaterialFromName(name: unknown): Record<string, unknown> {
  const lower = String(name || '').toLowerCase();
  const isMetal = /metal|steel|chrome|titanium|iron|aluminum|gold|brass|copper/.test(lower);
  const isGlow = /glow|neon|hologram|laser|emissive|plasma|led|cyan/.test(lower);
  let color = '#94a3b8';
  if (/^#[0-9a-f]{3,8}$/i.test(lower)) color = lower;
  else if (/black|obsidian|dark|carbon/.test(lower)) color = '#1e293b';
  else if (/white|pearl|ceramic/.test(lower)) color = '#f8fafc';
  else if (/cyan|hologram|holo|blue/.test(lower)) color = '#38bdf8';
  else if (/gold|brass|amber/.test(lower)) color = '#f59e0b';
  else if (/red|crimson|ruby/.test(lower)) color = '#ef4444';
  const mat: Record<string, unknown> = {
    type: 'physical',
    color,
    roughness: isMetal ? 0.25 : 0.45,
    metalness: isMetal ? 0.85 : 0.2
  };
  if (isGlow) {
    mat.emissive = color;
    mat.emissiveIntensity = 2.0;
  }
  return mat;
}

function resolveNodeMaterial(node: { material?: unknown }, materialTable: Record<string, Record<string, unknown>>): Record<string, unknown> {
  const ref = node && node.material;
  if (ref && typeof ref === 'object') return ref as Record<string, unknown>;
  if (typeof ref === 'string') {
    if (materialTable && materialTable[ref] && typeof materialTable[ref] === 'object') {
      const entry: Record<string, unknown> = { ...materialTable[ref] };
      if (!entry.type) entry.type = 'physical';
      return entry;
    }
    return inferMaterialFromName(ref);
  }
  return { type: 'physical', color: '#94a3b8', roughness: 0.5, metalness: 0.2 };
}

function extractNodeGeometry(raw: Record<string, unknown>): { type: string; params: Record<string, unknown> } | null {
  const geom = raw.geometry as { type?: unknown; params?: Record<string, unknown> } | undefined;
  if (geom && typeof geom === 'object' && typeof geom.type === 'string') {
    const params: Record<string, unknown> = { ...geom.params };
    for (const [k, v] of Object.entries(geom)) {
      if (k !== 'type' && k !== 'params') params[k] = v;
    }
    return { type: geom.type, params };
  }
  const fallbackType = raw.type || raw.primitive;
  if (typeof fallbackType === 'string') {
    const rawParams = raw.params as Record<string, unknown> | undefined;
    const params: Record<string, unknown> = { ...rawParams };
    if (Array.isArray(raw.size)) params.size = raw.size;
    if (typeof raw.radius === 'number') params.radius = raw.radius;
    if (typeof raw.height === 'number') params.height = raw.height;
    return { type: fallbackType, params };
  }
  return null;
}

function flattenNodeTree(
  rawNodes: unknown,
  materialTable: Record<string, Record<string, unknown>>,
  out: VisionSpecNode[] = [],
  inherited: [number, number, number] = [0, 0, 0]
): VisionSpecNode[] {
  for (const rawEntry of Array.isArray(rawNodes) ? rawNodes : []) {
    if (!rawEntry || typeof rawEntry !== 'object') continue;
    const raw = rawEntry as Record<string, unknown>;
    const transform = (raw.transform || {}) as Record<string, unknown>;
    const rawPos = raw.position || transform.position;
    const localPos = Array.isArray(rawPos) ? rawPos.map(Number) : [0, 0, 0];
    const worldPos: [number, number, number] = [
      inherited[0] + (localPos[0] || 0),
      inherited[1] + (localPos[1] || 0),
      inherited[2] + (localPos[2] || 0)
    ];
    const geom = extractNodeGeometry(raw);
    const nodeName = String(raw.id || raw.name || `node_${out.length}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    if (geom) {
      const rawRot = raw.rotation || transform.rotation;
      const rawScale = raw.scale || transform.scale;
      out.push({
        name: nodeName,
        geometry: geom,
        material: resolveNodeMaterial(raw, materialTable),
        transform: {
          position: worldPos,
          rotation: normalizeRotation(rawRot),
          scale: toVec3(rawScale, [1, 1, 1])
        }
      });
    }
    if (Array.isArray(raw.children)) flattenNodeTree(raw.children, materialTable, out, worldPos);
  }
  return out;
}

function structuralJsonToSpec(parsedJson: Record<string, unknown>): SynthesisSpecLike | null {
  const asset = parsedJson.asset && typeof parsedJson.asset === 'object' ? (parsedJson.asset as Record<string, unknown>) : {};
  const nodes = flattenNodeTree(parsedJson.nodes, (parsedJson.materials || {}) as Record<string, Record<string, unknown>>);
  if (nodes.length === 0) return null;
  const spec: SynthesisSpecLike = {
    name: String(asset.name || parsedJson.name || 'SynthesizedAsset'),
    archetype: String(asset.archetype || parsedJson.archetype || asset.class || 'application').toLowerCase(),
    target_polycount: Number(parsedJson.target_polycount || 50000),
    camera: parsedJson.camera as SynthesisSpecLike['camera'],
    lights: parsedJson.lights as SynthesisSpecLike['lights'],
    style: parsedJson.style as Record<string, unknown> | undefined,
    turnaround: parsedJson.turnaround,
    nodes
  };
  if (/quadruped|creature/i.test(String(asset.class || ''))) spec.archetype = 'game-creature';
  return spec;
}

function normalizeSpecNodeMaterials(spec: SynthesisSpecLike, materialTable: Record<string, Record<string, unknown>> = {}): SynthesisSpecLike {
  if (!spec || !Array.isArray(spec.nodes)) return spec;
  for (const node of spec.nodes) {
    if (node && typeof node === 'object') {
      node.material = resolveNodeMaterial(node, materialTable);
    }
  }
  return spec;
}

function resolveComponentPrimitive(desc: string, w: number, h: number, d: number): { primitive: string; params: Record<string, unknown> } {
  const isRectangularSubject = /\b(pack|bag|backpack|rucksack|pocket|pouch|strap|flap|panel|wall|door|case|box|cabinet|desk|table|chair|sofa|couch|monitor|laptop|phone|book|keyboard|brick|slab|shelf)\b/.test(desc);
  const aspectDelta = Math.abs(w - d) / Math.max(w, d, 0.001);

  if (!isRectangularSubject && /\b(lid|dome|cap|sphere|bulb|orb)\b/.test(desc)) {
    return {
      primitive: 'sphere',
      params: { radius: Math.max(w, d) * 0.5, widthSegments: 32, heightSegments: 24, size: [w, h, d] }
    };
  }
  if (!isRectangularSubject && /\b(ring|torus|rim|halo)\b/.test(desc)) {
    return {
      primitive: 'torus',
      params: { radius: Math.max(w, d) * 0.45, tube: Math.max(0.025, h * 0.35), radialSegments: 16, tubularSegments: 32, size: [w, h, d] }
    };
  }
  const isExplicitCylinder = /\b(pot|cylinder|barrel|column|pillar|pipe|bottle|cup|mug|jar|vase|can|vent|hinge)\b/.test(desc);
  const isRoundBody = !isRectangularSubject && aspectDelta <= 0.18 && /\b(body|housing|base)\b/.test(desc);
  if (isExplicitCylinder || isRoundBody) {
    const r = Number((Math.min(w, d) * 0.5).toFixed(4));
    return {
      primitive: 'cylinder',
      params: { radiusTop: r, radiusBottom: r, height: h, radialSegments: 32, size: [w, h, d] }
    };
  }
  return {
    primitive: 'roundedBox',
    params: { width: w, height: h, depth: d, size: [w, h, d] }
  };
}

function resolveBriefPlacement({ index: i, description: desc, height: h, depth: d, cursorY, mainDims }: {
  index: number;
  description: string;
  height: number;
  depth: number;
  cursorY: number;
  mainDims: [number, number, number];
}): { pos: [number, number, number]; nextY: number } {
  if (i === 0) return { pos: [0, Number((h * 0.5).toFixed(4)), 0], nextY: h };
  if (/\b(window|facade|glazing|screen|display|panel|grille)\b/.test(desc)) {
    return { pos: [0, Number((mainDims[1] * 0.58).toFixed(4)), Number((mainDims[2] * 0.5 + d * 0.25).toFixed(4))], nextY: cursorY };
  }
  if (/\b(canopy|entrance|door|porch|awning)\b/.test(desc)) {
    return { pos: [0, Number((Math.min(mainDims[1] * 0.28, h * 0.6)).toFixed(4)), Number((mainDims[2] * 0.5 + d * 0.45).toFixed(4))], nextY: cursorY };
  }
  if (/\b(sign|signage|cross|emblem|logo|badge)\b/.test(desc)) {
    return { pos: [0, Number((mainDims[1] * 0.86).toFixed(4)), Number((mainDims[2] * 0.5 + d * 0.35).toFixed(4))], nextY: cursorY };
  }
  const yCenter = Number((cursorY + h * 0.5).toFixed(4));
  return { pos: [0, yCenter, 0], nextY: cursorY + h * 0.88 };
}

function appendDetailPartsForVision(targetCount: number, nodes: VisionSpecNode[]): void {
  const partInputs: partLibrary.PartNodeSpec[] = nodes.map((n) => {
    const numParams: Record<string, number> = {};
    const geom = n.geometry || { type: 'box', params: {} };
    const mat = (n.material || {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(geom.params || {})) {
      if (typeof v === 'number') numParams[k] = v;
    }
    return {
      name: n.name,
      geometry: { type: geom.type, params: numParams },
      material: {
        type: 'physical',
        color: typeof mat.color === 'string' ? mat.color : '#94a3b8',
        metalness: Number(mat.metalness ?? 0.2),
        roughness: Number(mat.roughness ?? 0.45)
      },
      transform: n.transform || { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
    };
  });
  const extras = detailParts(targetCount, partInputs);
  for (const extra of extras) {
    nodes.push({
      name: extra.name,
      geometry: { type: extra.geometry.type, params: { ...extra.geometry.params } },
      material: { ...extra.material },
      transform: extra.transform
    });
  }
}

function specFromBriefComponents(
  brief: specBrief.ObjectBrief | null | undefined,
  name: string,
  effectiveArch: string,
  targetPolycount: number
): SynthesisSpecLike | null {
  if (!brief || !Array.isArray(brief.components) || brief.components.length === 0) return null;
  const nodes: VisionSpecNode[] = [];
  let cursorY = 0;
  let mainDims: [number, number, number] = [1.0, 1.0, 1.0];
  for (let i = 0; i < brief.components.length; i++) {
    const comp = brief.components[i] || ({} as specBrief.ObjectBriefComponent);
    const bbox = comp.relative_bbox || { w: 0.6, h: 0.35, d: 0.6 };
    const w = Math.max(0.08, Math.min(2.4, Number(bbox.w) || 0.6));
    const h = Math.max(0.06, Math.min(2.4, Number(bbox.h) || 0.35));
    const d = Math.max(0.08, Math.min(2.4, Number(bbox.d) || w));
    if (i === 0) mainDims = [w, h, d];
    const desc = `${comp.name || ''} ${comp.description || ''}`.toLowerCase();
    const { primitive, params } = resolveComponentPrimitive(desc, w, h, d);
    const { pos, nextY } = resolveBriefPlacement({ index: i, description: desc, height: h, depth: d, cursorY, mainDims });
    cursorY = nextY;
    const matText = String(comp.material || '').toLowerCase();
    const isMetal = /metal|steel|chrome|aluminum|iron|brass/.test(matText);
    const nodeName = String(comp.name || `part_${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    nodes.push({
      name: nodeName,
      part: { primitive, size: [w, h, d], position: pos, parent: i > 0 ? nodes[0].name : null, modifiers: { bevel: 0.02 } },
      geometry: { type: primitive, params },
      material: {
        type: 'physical',
        color: typeof comp.color === 'string' && comp.color.startsWith('#') ? comp.color : (i % 2 === 0 ? '#cbd5e1' : '#334155'),
        roughness: isMetal ? 0.22 : 0.38,
        metalness: isMetal ? 0.82 : 0.18,
        clearcoat: 0.35,
        ...(/\b(illuminat|neon|glow|beacon|led|light)\b/.test(desc) ? { emissive: comp.color || '#38bdf8', emissiveIntensity: 2.2 } : {})
      },
      transform: { position: pos, rotation: [0, 0, 0], scale: [1, 1, 1] }
    });
  }
  if (nodes.length < 8) appendDetailPartsForVision(8, nodes);
  const distinct = new Set(nodes.map((n) => String(n.material.color || '').toLowerCase()).filter(Boolean));
  if (distinct.size < 2 && nodes.length >= 2) {
    nodes[nodes.length - 1].material.color = distinct.has('#38bdf8') ? '#f59e0b' : '#38bdf8';
  }
  return {
    name: name || 'BriefSynthesizedAsset',
    archetype: effectiveArch || 'game-prop',
    target_polycount: targetPolycount || 12000,
    camera: { position: [0, Math.max(1.2, cursorY * 0.8), 2.8], fov: 40, target: [0, cursorY * 0.45, 0] },
    lights: [
      { type: 'ambient', color: '#ffffff', intensity: 0.85 },
      { type: 'directional', color: '#fef08a', intensity: 2.2, position: [3, 5, 4] },
      { type: 'point', color: '#38bdf8', intensity: 1.4, position: [-2, 2, 2] }
    ],
    nodes
  };
}

function toSynthesisSpec(raw: {
  name: string;
  archetype: string;
  target_polycount: number;
  camera: { position: [number, number, number]; fov: number; target: [number, number, number] };
  lights: Array<{ type: string; color: string; intensity: number; position?: [number, number, number] }>;
  style?: Record<string, unknown>;
  turnaround?: unknown;
  nodes: Array<{
    name: string;
    part?: Record<string, unknown>;
    geometry: { type: string; params: Record<string, unknown> };
    material: Record<string, unknown> | partLibrary.PartMaterialSpec | creatureSynthesizer.CreatureMaterial;
    transform: { position: [number, number, number]; rotation: [number, number, number]; scale: [number, number, number] };
  }>;
}): SynthesisSpecLike {
  return {
    name: raw.name,
    archetype: raw.archetype,
    target_polycount: raw.target_polycount,
    camera: raw.camera,
    lights: raw.lights,
    style: raw.style,
    turnaround: raw.turnaround,
    nodes: raw.nodes.map((n) => ({
      name: n.name,
      part: n.part,
      geometry: { type: n.geometry.type, params: { ...n.geometry.params } },
      material: { ...n.material },
      transform: n.transform
    }))
  };
}

function toDslSceneSpec(spec: SynthesisSpecLike): Parameters<typeof dslParser.specToDSL>[0] {
  const nodes: NonNullable<Parameters<typeof dslParser.specToDSL>[0]>['nodes'] = (spec.nodes || []).map((n) => ({
    name: n.name,
    geometry: n.geometry,
    material: {
      type: String(n.material.type || 'physical'),
      color: String(n.material.color || '#94a3b8'),
      roughness: Number(n.material.roughness ?? 0.45),
      metalness: Number(n.material.metalness ?? 0.2),
      ...(typeof n.material.emissive === 'string' ? { emissive: n.material.emissive } : {}),
      ...(typeof n.material.emissiveIntensity === 'number' ? { emissiveIntensity: n.material.emissiveIntensity } : {})
    },
    transform: n.transform
  }));
  return {
    name: spec.name,
    archetype: spec.archetype,
    target_polycount: spec.target_polycount,
    background: spec.background,
    camera: spec.camera,
    lights: spec.lights,
    nodes
  };
}

export {
  structuralJsonToSpec,
  normalizeSpecNodeMaterials,
  specFromBriefComponents,
  appendDetailPartsForVision,
  toSynthesisSpec,
  toDslSceneSpec
};
