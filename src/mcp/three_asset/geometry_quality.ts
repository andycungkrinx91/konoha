/**
 * Geometry hygiene for generated meshes.
 * Welds duplicate vertices, guarantees UV coverage for downstream texturing,
 * and restores coherent smooth normals where a surface is meant to read as one.
 */

import * as depLoader from './dep_loader';

export const WELD_TOLERANCE = 1e-4;
export const UV_WORLD_SCALE = 1;
const UV_AXIS_EPSILON = 1e-6;
export const DEGENERATE_AREA_EPSILON = 1e-10;
const SPATIAL_KEY_SCALE = 1e5;
const NORMAL_LEN_EPSILON = 1e-6;

export interface GeometryAudit {
  vertices: number;
  triangles: number;
  indexed: boolean;
  hasUv: boolean;
  hasNormals: boolean;
  invalidNormals: number;
  nonFiniteVertices: number;
  degenerateTriangles: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  watertight: boolean;
  manifold: boolean;
  issues: string[];
}

export interface GeometryValidationOptions {
  requireWatertight?: boolean;
  requireNormals?: boolean;
  allowDegenerate?: boolean;
  areaEpsilon?: number;
}

export interface GeometryValidationResult extends GeometryAudit {
  ok: boolean;
  passed: boolean;
}

export interface SceneMeshValidationEntry extends GeometryValidationResult {
  name: string;
}

export interface SceneGeometryValidationResult {
  ok: boolean;
  passed: boolean;
  meshCount: number;
  totalVertices: number;
  totalTriangles: number;
  totalDegenerateTriangles: number;
  totalBoundaryEdges: number;
  totalNonManifoldEdges: number;
  missingNormalMeshes: number;
  watertight: boolean;
  manifold: boolean;
  issues: string[];
  meshes: SceneMeshValidationEntry[];
}

let cachedUtils: unknown = null;

function getGeometryUtilsSync(): unknown {
  if (cachedUtils) return cachedUtils;
  try {
    cachedUtils = depLoader.loadAddon('utils/BufferGeometryUtils.js');
  } catch {
    cachedUtils = null;
  }
  return cachedUtils;
}

async function getGeometryUtils(): Promise<unknown> {
  if (cachedUtils) return cachedUtils;
  try {
    // three's addons ship no type declarations, so this dynamic import is deliberately
    // untyped: the module is resolved at runtime and its shape is not ours to declare.
    const mod = await import('three/addons/utils/BufferGeometryUtils.js' as string);
    cachedUtils = mod;
  } catch {
    cachedUtils = depLoader.loadAddon('utils/BufferGeometryUtils.js');
  }
  return cachedUtils;
}

function dominantAxis(geom: Record<string, any>): number {
  if (!geom.boundingBox) geom.computeBoundingBox();
  const size = geom.boundingBox.max.clone().sub(geom.boundingBox.min);
  if (size.x >= size.y && size.x >= size.z) return 0;
  return size.y >= size.z ? 1 : 2;
}

function projectPlanarUv(geom: Record<string, any>, axis: number): void {
  const pos = geom.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    let u;
    let v;
    if (axis === 0) {
      u = z;
      v = y;
    } else if (axis === 1) {
      u = x;
      v = z;
    } else {
      u = x;
      v = y;
    }
    uv[i * 2] = u * UV_WORLD_SCALE;
    uv[i * 2 + 1] = v * UV_WORLD_SCALE;
  }
  const attr = new geom.attributes.position.constructor(uv, 2);
  geom.setAttribute('uv', attr);
}

function ensureUv(geom: Record<string, any>): boolean {
  if (geom.attributes.uv) return false;
  projectPlanarUv(geom, dominantAxis(geom));
  return true;
}

function normalizeUvRange(geom: Record<string, any>): void {
  const uv = geom.attributes.uv;
  if (!uv) return;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < uv.count; i += 1) {
    const u = uv.getX(i);
    const v = uv.getY(i);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const spanU = maxU - minU;
  const spanV = maxV - minV;
  if (spanU <= UV_AXIS_EPSILON && spanV <= UV_AXIS_EPSILON) return;
  const scaleU = spanU > UV_AXIS_EPSILON ? 1 / spanU : 1;
  const scaleV = spanV > UV_AXIS_EPSILON ? 1 / spanV : 1;
  for (let i = 0; i < uv.count; i += 1) {
    uv.setXY(i, (uv.getX(i) - minU) * scaleU, (uv.getY(i) - minV) * scaleV);
  }
  uv.needsUpdate = true;
}

function weldVertices(
  utils: Record<string, any>,
  geom: Record<string, any>
): { geometry: Record<string, any>; welded: boolean } {
  if (!utils || typeof utils.mergeVertices !== 'function') return { geometry: geom, welded: false };
  try {
    const merged: Record<string, any> = utils.mergeVertices(geom, WELD_TOLERANCE);
    const before = geom.attributes.position ? geom.attributes.position.count : 0;
    const after = merged.attributes.position ? merged.attributes.position.count : before;
    if (after === 0 || after > before) return { geometry: geom, welded: false };
    geom.dispose();
    return { geometry: merged, welded: after < before };
  } catch {
    return { geometry: geom, welded: false };
  }
}

function readTriangleArea2(
  pos: Record<string, any>,
  ia: number,
  ib: number,
  ic: number
): { finite: boolean; area2: number } {
  const ax = pos.getX(ia);
  const ay = pos.getY(ia);
  const az = pos.getZ(ia);
  const bx = pos.getX(ib);
  const by = pos.getY(ib);
  const bz = pos.getZ(ib);
  const cx = pos.getX(ic);
  const cy = pos.getY(ic);
  const cz = pos.getZ(ic);
  if (
    !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
    !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
    !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
  ) {
    return { finite: false, area2: 0 };
  }
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const crossX = aby * acz - abz * acy;
  const crossY = abz * acx - abx * acz;
  const crossZ = abx * acy - aby * acx;
  return { finite: true, area2: Math.hypot(crossX, crossY, crossZ) };
}

function countInvalidNormals(geom: Record<string, any>): { hasNormals: boolean; invalidNormals: number } {
  const pos = geom?.attributes?.position;
  const norm = geom?.attributes?.normal;
  if (!pos || !norm || norm.count !== pos.count) {
    return { hasNormals: false, invalidNormals: pos ? pos.count : 0 };
  }
  let invalidNormals = 0;
  for (let i = 0; i < norm.count; i += 1) {
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) {
      invalidNormals += 1;
      continue;
    }
    if (Math.hypot(nx, ny, nz) <= NORMAL_LEN_EPSILON) {
      invalidNormals += 1;
    }
  }
  return { hasNormals: true, invalidNormals };
}

function hasValidNormals(geom: Record<string, any>): boolean {
  const check = countInvalidNormals(geom);
  return check.hasNormals && check.invalidNormals === 0;
}

function pruneDegenerateTriangles(
  geom: Record<string, any>,
  areaEpsilon: number = DEGENERATE_AREA_EPSILON
): { removedCount: number; remainingCount: number } {
  const pos = geom?.attributes?.position;
  if (!pos) return { removedCount: 0, remainingCount: 0 };
  const idx = geom.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  if (triCount <= 0) return { removedCount: 0, remainingCount: 0 };

  const kept: number[] = [];
  let removedCount = 0;
  for (let t = 0; t < triCount; t += 1) {
    const ia = idx ? idx.getX(t * 3) : t * 3;
    const ib = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const ic = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    if (ia === ib || ib === ic || ia === ic) {
      removedCount += 1;
      continue;
    }
    const { finite, area2 } = readTriangleArea2(pos, ia, ib, ic);
    if (!finite || area2 <= areaEpsilon) {
      removedCount += 1;
      continue;
    }
    kept.push(ia, ib, ic);
  }

  if (removedCount === 0) {
    return { removedCount: 0, remainingCount: triCount };
  }

  if (idx) {
    const ArrayCtor = pos.count <= 65535 ? Uint16Array : Uint32Array;
    const nextAttr = new idx.constructor(new ArrayCtor(kept), 1);
    nextAttr.needsUpdate = true;
    geom.setIndex(nextAttr);
  } else {
    for (const attrName of Object.keys(geom.attributes)) {
      const attr = geom.attributes[attrName];
      if (!attr || typeof attr.itemSize !== 'number' || !attr.array) continue;
      const itemSize = attr.itemSize;
      const TypedArrayCtor = attr.array.constructor;
      const nextData = new TypedArrayCtor(kept.length * itemSize);
      for (let outIdx = 0; outIdx < kept.length; outIdx += 1) {
        const srcVertex = kept[outIdx];
        const srcBase = srcVertex * itemSize;
        const dstBase = outIdx * itemSize;
        for (let k = 0; k < itemSize; k += 1) {
          nextData[dstBase + k] = attr.array[srcBase + k];
        }
      }
      const nextAttr = new attr.constructor(nextData, itemSize, attr.normalized);
      nextAttr.needsUpdate = true;
      geom.setAttribute(attrName, nextAttr);
    }
  }
  return { removedCount, remainingCount: Math.floor(kept.length / 3) };
}

function spatialVertexIdFactory(pos: Record<string, any>): {
  idOf: (index: number) => number;
  nonFiniteVertices: number;
} {
  const map = new Map<string, number>();
  let nextId = 0;
  let nonFiniteVertices = 0;
  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      nonFiniteVertices += 1;
    }
  }
  const idOf = (index: number): number => {
    const key = `${Math.round(pos.getX(index) * SPATIAL_KEY_SCALE)},${Math.round(pos.getY(index) * SPATIAL_KEY_SCALE)},${Math.round(pos.getZ(index) * SPATIAL_KEY_SCALE)}`;
    let id = map.get(key);
    if (id === undefined) {
      id = nextId;
      nextId += 1;
      map.set(key, id);
    }
    return id;
  };
  return { idOf, nonFiniteVertices };
}

function inspectGeometry(
  geom: Record<string, any>,
  options: GeometryValidationOptions = {}
): GeometryAudit {
  const requireWatertight = options.requireWatertight !== false;
  const requireNormals = options.requireNormals !== false;
  const allowDegenerate = options.allowDegenerate === true;
  const areaEpsilon = options.areaEpsilon ?? DEGENERATE_AREA_EPSILON;
  const pos = geom?.attributes?.position;
  if (!pos || pos.count === 0) {
    return {
      vertices: 0,
      triangles: 0,
      indexed: Boolean(geom?.index),
      hasUv: Boolean(geom?.attributes?.uv),
      hasNormals: false,
      invalidNormals: 0,
      nonFiniteVertices: 0,
      degenerateTriangles: 0,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      watertight: false,
      manifold: false,
      issues: ['Geometry has no vertex positions']
    };
  }

  const idx = geom.index;
  const triangles = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  const { hasNormals, invalidNormals } = countInvalidNormals(geom);
  const { idOf, nonFiniteVertices } = spatialVertexIdFactory(pos);
  const edgeCounts = new Map<string, number>();
  let degenerateTriangles = 0;

  for (let t = 0; t < triangles; t += 1) {
    const ia = idx ? idx.getX(t * 3) : t * 3;
    const ib = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const ic = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const { finite, area2 } = readTriangleArea2(pos, ia, ib, ic);
    if (!finite || ia === ib || ib === ic || ia === ic || area2 <= areaEpsilon) {
      degenerateTriangles += 1;
      continue;
    }
    const sa = idOf(ia);
    const sb = idOf(ib);
    const sc = idOf(ic);
    if (sa === sb || sb === sc || sa === sc) {
      degenerateTriangles += 1;
      continue;
    }
    for (const [u, v] of [[sa, sb], [sb, sc], [sc, sa]] as const) {
      const edgeKey = u < v ? `${u}:${v}` : `${v}:${u}`;
      edgeCounts.set(edgeKey, (edgeCounts.get(edgeKey) || 0) + 1);
    }
  }

  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of edgeCounts.values()) {
    if (count === 1) boundaryEdges += 1;
    else if (count > 2) nonManifoldEdges += 1;
  }

  const manifold = nonManifoldEdges === 0 && nonFiniteVertices === 0 && triangles > 0;
  const watertight = manifold && boundaryEdges === 0 && degenerateTriangles === 0;
  const issues: string[] = [];
  if (triangles === 0) issues.push('Geometry has zero triangles');
  if (nonFiniteVertices > 0) issues.push(`${nonFiniteVertices} non-finite vertex coordinate(s)`);
  if (!allowDegenerate && degenerateTriangles > 0) issues.push(`${degenerateTriangles} degenerate or zero-area triangle(s)`);
  if (requireNormals && (!hasNormals || invalidNormals > 0)) {
    issues.push(!hasNormals ? 'Missing vertex normals' : `${invalidNormals} invalid or zero-length vertex normal(s)`);
  }
  if (nonManifoldEdges > 0) issues.push(`${nonManifoldEdges} non-manifold edge(s) shared by >2 triangles`);
  if (requireWatertight && boundaryEdges > 0) issues.push(`${boundaryEdges} open boundary edge(s); mesh is not watertight`);

  return {
    vertices: pos.count,
    triangles,
    indexed: Boolean(idx),
    hasUv: Boolean(geom.attributes.uv),
    hasNormals,
    invalidNormals,
    nonFiniteVertices,
    degenerateTriangles,
    boundaryEdges,
    nonManifoldEdges,
    watertight,
    manifold,
    issues
  };
}

function validateGeometry(
  geom: Record<string, any>,
  options: GeometryValidationOptions = {}
): GeometryValidationResult {
  const audit = inspectGeometry(geom, options);
  const ok = audit.issues.length === 0;
  return { ...audit, ok, passed: ok };
}

function validateSceneGeometry(
  scene: Record<string, any>,
  options: GeometryValidationOptions = {}
): SceneGeometryValidationResult {
  const meshes: SceneMeshValidationEntry[] = [];
  const issues: string[] = [];
  let totalVertices = 0;
  let totalTriangles = 0;
  let totalDegenerateTriangles = 0;
  let totalBoundaryEdges = 0;
  let totalNonManifoldEdges = 0;
  let missingNormalMeshes = 0;

  const visit = (node: Record<string, any> | null | undefined): void => {
    if (!node || typeof node !== 'object') return;
    if (node.isMesh && node.geometry) {
      const name = String(node.name || `mesh_${meshes.length}`);
      const res = validateGeometry(node.geometry, options);
      meshes.push({ name, ...res });
      totalVertices += res.vertices;
      totalTriangles += res.triangles;
      totalDegenerateTriangles += res.degenerateTriangles;
      totalBoundaryEdges += res.boundaryEdges;
      totalNonManifoldEdges += res.nonManifoldEdges;
      if (!res.hasNormals || res.invalidNormals > 0) missingNormalMeshes += 1;
      for (const issue of res.issues) issues.push(`${name}: ${issue}`);
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) visit(child);
    }
  };

  if (scene && typeof scene.traverse === 'function') {
    scene.traverse((child: Record<string, any>) => {
      if (child && child.isMesh && child.geometry) {
        const name = String(child.name || `mesh_${meshes.length}`);
        const res = validateGeometry(child.geometry, options);
        meshes.push({ name, ...res });
        totalVertices += res.vertices;
        totalTriangles += res.triangles;
        totalDegenerateTriangles += res.degenerateTriangles;
        totalBoundaryEdges += res.boundaryEdges;
        totalNonManifoldEdges += res.nonManifoldEdges;
        if (!res.hasNormals || res.invalidNormals > 0) missingNormalMeshes += 1;
        for (const issue of res.issues) issues.push(`${name}: ${issue}`);
      }
    });
  } else {
    visit(scene);
  }

  if (meshes.length === 0) issues.push('Scene contains zero meshes');
  const manifold = meshes.length > 0 && totalNonManifoldEdges === 0 && meshes.every((m) => m.manifold);
  const watertight = manifold && totalBoundaryEdges === 0 && totalDegenerateTriangles === 0;
  const ok = issues.length === 0;
  return {
    ok,
    passed: ok,
    meshCount: meshes.length,
    totalVertices,
    totalTriangles,
    totalDegenerateTriangles,
    totalBoundaryEdges,
    totalNonManifoldEdges,
    missingNormalMeshes,
    watertight,
    manifold,
    issues,
    meshes
  };
}

function finalizeGeometryWithUtils(
  geom: Record<string, any>,
  utils: Record<string, any> | null,
  options: Record<string, unknown> = {}
): Record<string, any> {
  if (!geom || typeof geom.getAttribute !== 'function') return geom;
  const smooth = options.smooth === true;
  const wantWeld = options.weld !== false;
  const wantUv = options.uv !== false;
  const wantPrune = options.pruneDegenerate !== false;
  let result = geom;
  let welded = false;
  if (wantWeld && utils) {
    const weldOutcome = weldVertices(utils, result);
    result = weldOutcome.geometry;
    welded = weldOutcome.welded;
  }
  if (wantPrune) {
    pruneDegenerateTriangles(result);
  }
  if (wantUv) ensureUv(result);
  const needsNormals = !hasValidNormals(result) || (smooth && welded);
  if (needsNormals && typeof result.computeVertexNormals === 'function') {
    result.computeVertexNormals();
  }
  // UVs stay in world meters on purpose: per-mesh 0..1 normalization would break
  // texel-density continuity across parts that share a material.
  if (typeof result.computeBoundingBox === 'function') result.computeBoundingBox();
  if (typeof result.computeBoundingSphere === 'function') result.computeBoundingSphere();
  return result;
}

function finalizeGeometrySync(
  _THREE: Record<string, any>,
  geom: Record<string, any>,
  options: Record<string, unknown> = {}
): Record<string, any> {
  if (!geom || typeof geom.getAttribute !== 'function') return geom;
  const wantWeld = options.weld !== false;
  const utils = wantWeld ? (getGeometryUtilsSync() as Record<string, any> | null) : null;
  return finalizeGeometryWithUtils(geom, utils, options);
}

/**
 * @param {object} THREE three module namespace
 * @param {object} geom BufferGeometry
 * @param {object} options { smooth, weld, uv, pruneDegenerate }
 * @returns {object} BufferGeometry (possibly a replacement instance)
 */
async function finalizeGeometry(
  _THREE: Record<string, any>,
  geom: Record<string, any>,
  options: Record<string, unknown> = {}
): Promise<Record<string, any>> {
  if (!geom || typeof geom.getAttribute !== 'function') return geom;
  const smooth = options.smooth === true;
  const wantWeld = options.weld !== false;
  const utils = (wantWeld || smooth)
    ? ((await getGeometryUtils()) as Record<string, any>)
    : null;
  return finalizeGeometryWithUtils(geom, utils, options);
}

function geometryStats(geom: Record<string, any>): Record<string, number | boolean> {
  if (!geom || !geom.attributes) return { triangles: 0, vertices: 0, indexed: false, hasUv: false };
  const pos = geom.attributes.position;
  const vertices = pos ? pos.count : 0;
  const triangles = geom.index ? Math.floor(geom.index.count / 3) : Math.floor(vertices / 3);
  return {
    triangles,
    vertices,
    indexed: Boolean(geom.index),
    hasUv: Boolean(geom.attributes.uv)
  };
}

export {
  getGeometryUtils,
  finalizeGeometry,
  finalizeGeometrySync,
  pruneDegenerateTriangles,
  hasValidNormals,
  inspectGeometry,
  validateGeometry,
  validateSceneGeometry,
  ensureUv,
  normalizeUvRange,
  geometryStats
};
