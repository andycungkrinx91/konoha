'use strict';

/**
 * Canonical 3D asset handoff manifest builder for Jonin and external web targets.
 * Extracts actual PBR materials, bounding dimensions, scale, and mesh metrics from
 * exported glTF binary (.glb) payloads with scene-spec fallback, and emits a stable
 * `manifest.json` alongside promoted assets.
 */

import * as fs from 'fs';
import * as path from 'path';

export const ASSET_MANIFEST_FILENAME = 'manifest.json';
export const ASSET_MANIFEST_SCHEMA_VERSION = '1.0.0';

export interface YamanakaHandoffMaterial {
  name: string;
  type: string;
  color: string;
  roughness: number;
  metalness: number;
  clearcoat?: number;
  clearcoat_roughness?: number;
  transmission?: number;
  ior?: number;
  emissive?: string;
  emissive_intensity?: number;
  opacity?: number;
  transparent?: boolean;
}

export interface YamanakaHandoffScale {
  factor: number;
  axes: [number, number, number];
  target_extent: number;
  max_extent: number;
  dimensions: [number, number, number];
  bounds_min: [number, number, number];
  bounds_max: [number, number, number];
  grounded: boolean;
}

export interface YamanakaHandoffGeometrySummary {
  vertex_count: number;
  triangle_count: number;
  mesh_count: number;
  watertight: boolean;
  manifold: boolean;
  degenerate_triangles: number;
  non_manifold_edges: number;
}

export interface YamanakaAssetHandoffManifest {
  schema_version: '1.0.0';
  asset_id: string;
  job_id: string | null;
  display_name: string;
  archetype: string;
  profile: string;
  quality_preset: string;
  source_mode: string;
  path: string;
  primary_glb_path: string;
  format: string;
  formats: Record<string, string>;
  preview_image: string | null;
  preview_png_path: string | null;
  up_axis: 'Y';
  handedness: 'right-handed';
  units: 'meters';
  scale: YamanakaHandoffScale;
  materials: YamanakaHandoffMaterial[];
  geometry: YamanakaHandoffGeometrySummary;
  web_endpoints: {
    glb: string;
    preview: string;
    manifest: string;
  };
  created_at: string;
}

export interface BuildAssetHandoffInput {
  assetId: string;
  jobId?: string | null;
  assetDir: string;
  assetRel?: string;
  primaryGlbPath: string;
  previewPngPath?: string | null;
  displayName?: string;
  archetype?: string;
  profile?: string;
  qualityPreset?: string;
  sourceMode?: string;
  format?: string;
  formats?: Record<string, unknown>;
  spec?: Record<string, unknown> | null;
  materials?: unknown[];
  vertexCount?: number;
  triangleCount?: number;
  meshCount?: number;
  watertight?: boolean;
  manifold?: boolean;
  degenerateTriangles?: number;
  nonManifoldEdges?: number;
  targetExtent?: number;
  createdAt?: string;
}

interface GlbInspectionResult {
  materials: YamanakaHandoffMaterial[];
  vertexCount: number;
  triangleCount: number;
  meshCount: number;
  boundsMin: [number, number, number] | null;
  boundsMax: [number, number, number] | null;
}

function linearChannelToSrgbByte(linear: number): number {
  const clamped = Math.max(0, Math.min(1, linear));
  const srgb = clamped <= 0.0031308
    ? clamped * 12.92
    : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(srgb * 255)));
}

function rgbaFactorToHex(factor: unknown, fallback = '#cbd5e1'): string {
  if (!Array.isArray(factor) || factor.length < 3) return fallback;
  const r = linearChannelToSrgbByte(Number(factor[0]) || 0);
  const g = linearChannelToSrgbByte(Number(factor[1]) || 0);
  const b = linearChannelToSrgbByte(Number(factor[2]) || 0);
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function roundNum(val: number, digits = 4): number {
  if (!Number.isFinite(val)) return 0;
  return Number(val.toFixed(digits));
}

function mulMat4(a: readonly number[], b: readonly number[]): number[] {
  const out = Array.from({ length: 16 }, () => 0);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      out[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return out;
}

function nodeLocalMatrix(node: Record<string, any>): number[] {
  if (Array.isArray(node.matrix) && node.matrix.length === 16) {
    return node.matrix.map((v: unknown) => Number(v) || 0);
  }
  const t = Array.isArray(node.translation) ? node.translation : [0, 0, 0];
  const r = Array.isArray(node.rotation) ? node.rotation : [0, 0, 0, 1];
  const s = Array.isArray(node.scale) ? node.scale : [1, 1, 1];
  const x = Number(r[0]) || 0;
  const y = Number(r[1]) || 0;
  const z = Number(r[2]) || 0;
  const w = Number(r[3] ?? 1) || 0;
  const sx = Number(s[0] ?? 1);
  const sy = Number(s[1] ?? 1);
  const sz = Number(s[2] ?? 1);
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    Number(t[0]) || 0, Number(t[1]) || 0, Number(t[2]) || 0, 1
  ];
}

function transformPoint(m: readonly number[], pt: [number, number, number]): [number, number, number] {
  return [
    m[0] * pt[0] + m[4] * pt[1] + m[8] * pt[2] + m[12],
    m[1] * pt[0] + m[5] * pt[1] + m[9] * pt[2] + m[13],
    m[2] * pt[0] + m[6] * pt[1] + m[10] * pt[2] + m[14]
  ];
}

function parseGlbMaterials(gltf: Record<string, any>): YamanakaHandoffMaterial[] {
  const rawMats = Array.isArray(gltf.materials) ? gltf.materials : [];
  return rawMats.map((raw: Record<string, any>, idx: number) => {
    const pbr = (raw.pbrMetallicRoughness || {}) as Record<string, any>;
    const ext = (raw.extensions || {}) as Record<string, any>;
    const clearcoatExt = ext.KHR_materials_clearcoat as Record<string, any> | undefined;
    const transExt = ext.KHR_materials_transmission as Record<string, any> | undefined;
    const iorExt = ext.KHR_materials_ior as Record<string, any> | undefined;
    const emissiveExt = ext.KHR_materials_emissive_strength as Record<string, any> | undefined;
    const alpha = Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length >= 4
      ? Number(pbr.baseColorFactor[3])
      : 1;

    const entry: YamanakaHandoffMaterial = {
      name: String(raw.name || `material_${idx}`),
      type: (clearcoatExt || transExt || iorExt) ? 'physical' : 'standard',
      color: rgbaFactorToHex(pbr.baseColorFactor),
      roughness: roundNum(typeof pbr.roughnessFactor === 'number' ? pbr.roughnessFactor : 0.5, 3),
      metalness: roundNum(typeof pbr.metallicFactor === 'number' ? pbr.metallicFactor : 0.0, 3)
    };
    if (clearcoatExt && typeof clearcoatExt.clearcoatFactor === 'number') {
      entry.clearcoat = roundNum(clearcoatExt.clearcoatFactor, 3);
      if (typeof clearcoatExt.clearcoatRoughnessFactor === 'number') {
        entry.clearcoat_roughness = roundNum(clearcoatExt.clearcoatRoughnessFactor, 3);
      }
    }
    if (transExt && typeof transExt.transmissionFactor === 'number') {
      entry.transmission = roundNum(transExt.transmissionFactor, 3);
    }
    if (iorExt && typeof iorExt.ior === 'number') {
      entry.ior = roundNum(iorExt.ior, 3);
    }
    if (Array.isArray(raw.emissiveFactor) && raw.emissiveFactor.some((v: unknown) => Number(v) > 0)) {
      entry.emissive = rgbaFactorToHex(raw.emissiveFactor, '#000000');
      entry.emissive_intensity = roundNum(
        typeof emissiveExt?.emissiveStrength === 'number' ? emissiveExt.emissiveStrength : 1.0,
        3
      );
    }
    if (alpha < 0.999 || raw.alphaMode === 'BLEND') {
      entry.opacity = roundNum(alpha, 3);
      entry.transparent = true;
    }
    return entry;
  });
}

function expandWorldAabb(
  worldMatrix: readonly number[],
  pMin: [number, number, number],
  pMax: [number, number, number],
  bounds: { min: [number, number, number]; max: [number, number, number] }
): void {
  const xs = [pMin[0], pMax[0]];
  const ys = [pMin[1], pMax[1]];
  const zs = [pMin[2], pMax[2]];
  for (let ix = 0; ix < 2; ix += 1) {
    for (let iy = 0; iy < 2; iy += 1) {
      for (let iz = 0; iz < 2; iz += 1) {
        const [wx, wy, wz] = transformPoint(worldMatrix, [xs[ix], ys[iy], zs[iz]]);
        if (wx < bounds.min[0]) bounds.min[0] = wx;
        if (wy < bounds.min[1]) bounds.min[1] = wy;
        if (wz < bounds.min[2]) bounds.min[2] = wz;
        if (wx > bounds.max[0]) bounds.max[0] = wx;
        if (wy > bounds.max[1]) bounds.max[1] = wy;
        if (wz > bounds.max[2]) bounds.max[2] = wz;
      }
    }
  }
}

function accumulateMeshPrimitives(
  mesh: Record<string, any>,
  accessors: Record<string, any>[],
  worldMatrix: readonly number[],
  stats: { vertexCount: number; triangleCount: number },
  bounds: { min: [number, number, number]; max: [number, number, number] }
): void {
  const prims = Array.isArray(mesh.primitives) ? mesh.primitives : [];
  for (const prim of prims) {
    const posIdx = prim?.attributes?.POSITION;
    const posAcc = typeof posIdx === 'number' ? accessors[posIdx] : null;
    if (!posAcc) continue;
    const vCount = Number(posAcc.count) || 0;
    stats.vertexCount += vCount;
    const idxAcc = typeof prim.indices === 'number' ? accessors[prim.indices] : null;
    stats.triangleCount += idxAcc ? Math.floor((Number(idxAcc.count) || 0) / 3) : Math.floor(vCount / 3);
    if (Array.isArray(posAcc.min) && Array.isArray(posAcc.max)) {
      expandWorldAabb(worldMatrix, posAcc.min as [number, number, number], posAcc.max as [number, number, number], bounds);
    }
  }
}

function inspectGlbFile(glbPath: string): GlbInspectionResult | null {
  try {
    if (!glbPath || !fs.existsSync(glbPath)) return null;
    const buf = fs.readFileSync(glbPath);
    if (buf.byteLength < 28 || buf.toString('utf8', 0, 4) !== 'glTF' || buf.readUInt32LE(4) !== 2) {
      return null;
    }
    const chunk0Length = buf.readUInt32LE(12);
    const chunk0Type = buf.readUInt32LE(16);
    if (chunk0Type !== 0x4e4f534a || 20 + chunk0Length > buf.byteLength) {
      return null;
    }
    const gltf = JSON.parse(buf.toString('utf8', 20, 20 + chunk0Length)) as Record<string, any>;
    const materials = parseGlbMaterials(gltf);
    const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : [];
    const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : [];
    const nodes = Array.isArray(gltf.nodes) ? gltf.nodes : [];
    const scenes = Array.isArray(gltf.scenes) ? gltf.scenes : [];
    const defaultScene = scenes[Number(gltf.scene) || 0] as { nodes?: number[] } | undefined;
    const rootIndices = Array.isArray(defaultScene?.nodes)
      ? defaultScene.nodes
      : nodes.map((_: unknown, i: number) => i);

    const stats = { vertexCount: 0, triangleCount: 0, meshCount: 0 };
    const bounds = {
      min: [Infinity, Infinity, Infinity] as [number, number, number],
      max: [-Infinity, -Infinity, -Infinity] as [number, number, number]
    };
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const visitedNodes = new Set<number>();

    const visitNode = (nodeIdx: number, parentMatrix: readonly number[]): void => {
      if (visitedNodes.has(nodeIdx) || !nodes[nodeIdx]) return;
      visitedNodes.add(nodeIdx);
      const node = nodes[nodeIdx] as Record<string, any>;
      const worldMatrix = mulMat4(parentMatrix, nodeLocalMatrix(node));
      if (typeof node.mesh === 'number' && meshes[node.mesh]) {
        stats.meshCount += 1;
        accumulateMeshPrimitives(meshes[node.mesh], accessors, worldMatrix, stats, bounds);
      }
      if (!Array.isArray(node.children)) return;
      for (const childIdx of node.children) visitNode(Number(childIdx), worldMatrix);
    };

    for (const rootIdx of rootIndices) visitNode(Number(rootIdx), identity);

    const hasBounds = Number.isFinite(bounds.min[0]) && Number.isFinite(bounds.max[0]);
    return {
      materials,
      vertexCount: stats.vertexCount,
      triangleCount: stats.triangleCount,
      meshCount: stats.meshCount || meshes.length,
      boundsMin: hasBounds ? [roundNum(bounds.min[0]), roundNum(bounds.min[1]), roundNum(bounds.min[2])] : null,
      boundsMax: hasBounds ? [roundNum(bounds.max[0]), roundNum(bounds.max[1]), roundNum(bounds.max[2])] : null
    };
  } catch {
    return null;
  }
}

function normalizeMaterialEntry(raw: Record<string, unknown>, fallbackName: string): YamanakaHandoffMaterial {
  const mat: YamanakaHandoffMaterial = {
    name: String(raw.name || fallbackName),
    type: String(raw.type || 'physical'),
    color: typeof raw.color === 'string' ? raw.color : '#cbd5e1',
    roughness: roundNum(typeof raw.roughness === 'number' ? raw.roughness : 0.35, 3),
    metalness: roundNum(typeof raw.metalness === 'number' ? raw.metalness : 0.5, 3)
  };
  if (typeof raw.clearcoat === 'number') mat.clearcoat = roundNum(raw.clearcoat, 3);
  if (typeof raw.clearcoatRoughness === 'number') mat.clearcoat_roughness = roundNum(raw.clearcoatRoughness, 3);
  if (typeof raw.transmission === 'number') mat.transmission = roundNum(raw.transmission, 3);
  if (typeof raw.ior === 'number') mat.ior = roundNum(raw.ior, 3);
  if (typeof raw.emissive === 'string') {
    mat.emissive = raw.emissive;
    mat.emissive_intensity = roundNum(typeof raw.emissiveIntensity === 'number' ? raw.emissiveIntensity : 1.0, 3);
  }
  if (typeof raw.opacity === 'number') {
    mat.opacity = roundNum(raw.opacity, 3);
    mat.transparent = Boolean(raw.transparent) || raw.opacity < 1.0;
  }
  return mat;
}

function appendUniqueSpecMaterial(
  node: Record<string, unknown>,
  seen: Set<string>,
  out: YamanakaHandoffMaterial[]
): void {
  if (!node.material || typeof node.material !== 'object') return;
  const entry = normalizeMaterialEntry(
    node.material as Record<string, unknown>,
    String(node.name || `material_${out.length}`)
  );
  const dedupKey = JSON.stringify([
    entry.type, entry.color, entry.roughness, entry.metalness,
    entry.clearcoat ?? null, entry.transmission ?? null, entry.emissive ?? null
  ]);
  if (seen.has(dedupKey)) return;
  seen.add(dedupKey);
  out.push(entry);
}

function extractSpecMaterials(spec: Record<string, unknown> | null | undefined): YamanakaHandoffMaterial[] {
  if (!spec || !Array.isArray(spec.nodes)) return [];
  const seen = new Set<string>();
  const out: YamanakaHandoffMaterial[] = [];
  const visit = (nodes: unknown[]): void => {
    for (const item of nodes) {
      if (!item || typeof item !== 'object') continue;
      const node = item as Record<string, unknown>;
      const csg = node.csg as { operands?: unknown[] } | undefined;
      if (csg && Array.isArray(csg.operands)) {
        visit(csg.operands);
        continue;
      }
      appendUniqueSpecMaterial(node, seen, out);
    }
  };
  visit(spec.nodes);
  return out;
}

function resolveAvailableFormats(
  assetDir: string,
  primaryGlbRel: string,
  providedFormats?: Record<string, unknown>
): Record<string, string> {
  const formats: Record<string, string> = { glb: primaryGlbRel };
  const knownFiles: Array<[string, string]> = [
    ['gltf', 'scene.gltf'],
    ['obj', 'model.obj'],
    ['stl', 'model.stl'],
    ['ply', 'model.ply'],
    ['usdz', 'model.usdz']
  ];
  for (const [key, filename] of knownFiles) {
    if (fs.existsSync(path.join(assetDir, filename))) {
      formats[key] = filename;
    }
  }
  if (providedFormats && typeof providedFormats === 'object') {
    for (const [k, v] of Object.entries(providedFormats)) {
      if (typeof v === 'string' && v && !formats[k]) {
        formats[k] = path.isAbsolute(v) ? path.relative(assetDir, v).replace(/\\/g, '/') : v;
      }
    }
  }
  return formats;
}

function buildAssetHandoffManifest(input: BuildAssetHandoffInput): YamanakaAssetHandoffManifest {
  const glbInspection = inspectGlbFile(input.primaryGlbPath);
  const glbRel = path.relative(input.assetDir, input.primaryGlbPath).replace(/\\/g, '/') || 'model.glb';
  const previewRel = input.previewPngPath && fs.existsSync(input.previewPngPath)
    ? path.relative(input.assetDir, input.previewPngPath).replace(/\\/g, '/')
    : null;
  const assetRelPrefix = input.assetRel ? input.assetRel.replace(/\\/g, '/') : `assets/${input.assetId}`;

  const rawMaterials = Array.isArray(input.materials) && input.materials.length > 0
    ? input.materials.map((m, i) => normalizeMaterialEntry(m as Record<string, unknown>, `material_${i}`))
    : (glbInspection && glbInspection.materials.length > 0
      ? glbInspection.materials
      : extractSpecMaterials(input.spec));
  const materials = rawMaterials.length > 0
    ? rawMaterials
    : [{ name: 'default_pbr', type: 'physical', color: '#cbd5e1', roughness: 0.35, metalness: 0.5 }];

  const boundsMin = glbInspection?.boundsMin || [-0.5, 0, -0.5];
  const boundsMax = glbInspection?.boundsMax || [0.5, 1, 0.5];
  const dimensions: [number, number, number] = [
    roundNum(Math.max(0, boundsMax[0] - boundsMin[0])),
    roundNum(Math.max(0, boundsMax[1] - boundsMin[1])),
    roundNum(Math.max(0, boundsMax[2] - boundsMin[2]))
  ];
  const maxExtent = roundNum(Math.max(dimensions[0], dimensions[1], dimensions[2]));
  const targetExtent = input.targetExtent ?? 3.0;
  const nonManifoldEdges = Math.max(0, Number(input.nonManifoldEdges) || 0);
  const degenerateTriangles = Math.max(0, Number(input.degenerateTriangles) || 0);
  const watertight = input.watertight !== undefined ? Boolean(input.watertight) : nonManifoldEdges === 0;
  const manifold = input.manifold !== undefined ? Boolean(input.manifold) : nonManifoldEdges === 0;

  return {
    schema_version: ASSET_MANIFEST_SCHEMA_VERSION,
    asset_id: input.assetId,
    job_id: input.jobId || null,
    display_name: input.displayName || 'Generated 3D Asset',
    archetype: input.archetype || 'auto',
    profile: input.profile || 'production_pbr',
    quality_preset: input.qualityPreset || 'normal',
    source_mode: input.sourceMode || 'text_to_3d',
    path: glbRel,
    primary_glb_path: `${assetRelPrefix}/${glbRel}`,
    format: String(input.format || 'glb').toLowerCase(),
    formats: resolveAvailableFormats(input.assetDir, glbRel, input.formats),
    preview_image: previewRel,
    preview_png_path: previewRel ? `${assetRelPrefix}/${previewRel}` : null,
    up_axis: 'Y',
    handedness: 'right-handed',
    units: 'meters',
    scale: {
      factor: 1.0,
      axes: [1, 1, 1],
      target_extent: targetExtent,
      max_extent: maxExtent,
      dimensions,
      bounds_min: boundsMin,
      bounds_max: boundsMax,
      grounded: boundsMin[1] >= -0.05
    },
    materials,
    geometry: {
      vertex_count: Math.max(0, Number(input.vertexCount) || glbInspection?.vertexCount || 0),
      triangle_count: Math.max(0, Number(input.triangleCount) || glbInspection?.triangleCount || 0),
      mesh_count: Math.max(0, Number(input.meshCount) || glbInspection?.meshCount || 0),
      watertight,
      manifold,
      degenerate_triangles: degenerateTriangles,
      non_manifold_edges: nonManifoldEdges
    },
    web_endpoints: {
      glb: `/api/v1/3d/assets/${input.assetId}/download/glb`,
      preview: `/api/v1/3d/assets/${input.assetId}/download/preview`,
      manifest: `/api/v1/3d/assets/${input.assetId}/download/metadata_json`
    },
    created_at: input.createdAt || new Date().toISOString()
  };
}

function writeAssetHandoffManifest(
  assetDir: string,
  input: BuildAssetHandoffInput
): { manifestPath: string; manifest: YamanakaAssetHandoffManifest } {
  fs.mkdirSync(assetDir, { recursive: true });
  const manifest = buildAssetHandoffManifest(input);
  const manifestPath = path.join(assetDir, ASSET_MANIFEST_FILENAME);
  const tmpPath = path.join(assetDir, `${ASSET_MANIFEST_FILENAME}.tmp.${process.pid}.${Date.now()}`);
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), 'utf8');
  fs.renameSync(tmpPath, manifestPath);
  return { manifestPath, manifest };
}

export {
  inspectGlbFile,
  extractSpecMaterials,
  buildAssetHandoffManifest,
  writeAssetHandoffManifest
};
