/**
 * Procedural Three.js Scene Builder from validated scene specification.
 * Supports CSG booleans via manifold-3d WASM with graceful THREE.Group fallback.
 */

import * as depLoader from './dep_loader';
import * as geometryQuality from './geometry_quality';
import { POLYCOUNT_CEILING, POLYCOUNT_FLOOR } from './quality_levels';
import { calculateTriangles, buildCsgNode } from './scene_csg';

const SMOOTH_PRIMITIVES = new Set([
  'sphere', 'capsule', 'cylinder', 'torus', 'torusKnot',
  'cone', 'lathe', 'tube', 'dodecahedron', 'icosahedron'
]);

export interface ThreeVec3Like {
  set: (x: number, y: number, z: number) => void;
  [key: string]: unknown;
}

export interface ThreeObject {
  name?: string;
  position?: ThreeVec3Like;
  rotation?: ThreeVec3Like;
  scale?: ThreeVec3Like;
  castShadow?: boolean;
  receiveShadow?: boolean;
  isObject3D?: boolean;
  matrixAutoUpdate?: boolean;
  index?: unknown;
  attributes?: Record<string, unknown>;
  add?: (...children: ThreeObject[]) => void;
  updateMatrix?: () => void;
  lookAt?: (target: ThreeObject) => void;
  target?: ThreeObject;
  [key: string]: unknown;
}

export interface ThreeSceneObject extends ThreeObject {
  name: string;
  add: (...children: Record<string, unknown>[]) => void;
}

export interface ThreeCameraObject extends ThreeObject {
  position: ThreeVec3Like;
  lookAt: (target: ThreeObject) => void;
}

export interface ThreeMeshObject extends ThreeObject {
  name: string;
  position: ThreeVec3Like;
  rotation: ThreeVec3Like;
  scale: ThreeVec3Like;
  castShadow: boolean;
  receiveShadow: boolean;
}

export interface ThreeLightObject extends ThreeObject {
  position: ThreeVec3Like;
  add: (...children: Record<string, unknown>[]) => void;
  target?: ThreeObject;
}

export type ThreeConstructor<T = ThreeObject> = new (...args: unknown[]) => T;

export interface MaterialOptions {
  color: ThreeObject;
  roughness: number;
  metalness: number;
  wireframe: boolean;
  emissive?: ThreeObject;
  emissiveIntensity?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  transmission?: number;
  ior?: number;
  sheen?: number;
  sheenRoughness?: number;
  sheenColor?: ThreeObject;
  specularIntensity?: number;
  opacity?: number;
  transparent?: boolean;
  [key: string]: unknown;
}

export interface ThreeModule {
  SphereGeometry: ThreeConstructor;
  CylinderGeometry: ThreeConstructor;
  TorusGeometry: ThreeConstructor;
  TorusKnotGeometry: ThreeConstructor;
  ConeGeometry: ThreeConstructor;
  PlaneGeometry: ThreeConstructor;
  DodecahedronGeometry: ThreeConstructor;
  IcosahedronGeometry: ThreeConstructor;
  CapsuleGeometry: ThreeConstructor;
  LatheGeometry: ThreeConstructor;
  Vector2: ThreeConstructor;
  Vector3: ThreeConstructor;
  CatmullRomCurve3: ThreeConstructor;
  TubeGeometry: ThreeConstructor;
  BoxGeometry: ThreeConstructor;
  Color: ThreeConstructor;
  MeshPhysicalMaterial: ThreeConstructor;
  MeshStandardMaterial: ThreeConstructor;
  Scene: ThreeConstructor<ThreeSceneObject>;
  Mesh: ThreeConstructor<ThreeMeshObject>;
  DirectionalLight: ThreeConstructor<ThreeLightObject>;
  PointLight: ThreeConstructor<ThreeLightObject>;
  PerspectiveCamera: ThreeConstructor<ThreeCameraObject>;
  [key: string]: unknown;
}

export type RoundedBoxCtor = new (
  width: number,
  height: number,
  depth: number,
  segments?: number,
  radius?: number
) => ThreeObject;

export interface SceneGeometryParams {
  radius?: number;
  widthSegments?: number;
  heightSegments?: number;
  radiusTop?: number;
  radiusBottom?: number;
  height?: number;
  radialSegments?: number;
  tubularSegments?: number;
  p?: number;
  q?: number;
  width?: number;
  depth?: number;
  detail?: number;
  length?: number;
  capSegments?: number;
  profile?: number[][];
  points?: number[][];
  [key: string]: unknown;
}

export interface SceneGeometrySpec {
  type?: string;
  params?: SceneGeometryParams;
}

export interface SceneMaterialSpec {
  type?: string;
  color?: string;
  roughness?: number;
  metalness?: number;
  wireframe?: boolean;
  emissive?: string;
  emissiveIntensity?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  transmission?: number;
  ior?: number;
  sheen?: number;
  sheenRoughness?: number;
  sheenColor?: string;
  subsurface?: number;
  opacity?: number;
  transparent?: boolean;
}

export interface SceneCsgSpec {
  op?: string;
  operands?: SceneNodeSpec[];
  [key: string]: unknown;
}

export interface SceneNodeSpec {
  name?: string;
  csg?: SceneCsgSpec;
  geometry?: SceneGeometrySpec;
  material?: SceneMaterialSpec;
  transform?: {
    position?: number[];
    rotation?: number[];
    scale?: number[];
  };
  [key: string]: unknown;
}

export interface SceneLightSpec {
  type?: string;
  color?: string;
  intensity?: number;
  position?: number[];
}

export interface SceneSpec {
  name?: string;
  target_polycount?: number;
  style?: { bevel?: number; [key: string]: unknown };
  nodes?: SceneNodeSpec[];
  lights?: SceneLightSpec[];
  camera?: {
    fov?: number;
    position?: number[];
    target?: number[];
  };
}

export interface BuiltSceneResult {
  scene: ThreeSceneObject;
  camera: ThreeCameraObject;
  triangleCount: number;
  vertexCount: number;
  meshCount: number;
  triangleBudget?: number | null;
  budgetClamped?: boolean;
  geometryValidation?: geometryQuality.SceneGeometryValidationResult;
}

export interface ManifoldWasmModule {
  setup?: () => void;
  Manifold?: unknown;
  [key: string]: unknown;
}

type ManifoldInitFn = () => Promise<ManifoldWasmModule> | ManifoldWasmModule;
type ManifoldModuleImport = ManifoldInitFn & { default?: ManifoldInitFn };

let cachedThree: ThreeModule | null = null;
let cachedManifold: ManifoldWasmModule | null = null;
let manifoldInitAttempted = false;
let cachedRoundedBox: RoundedBoxCtor | null = null;
let roundedBoxAttempted = false;

async function getThree(): Promise<ThreeModule> {
  if (cachedThree) return cachedThree;
  try {
    cachedThree = (await import('three' as string)) as ThreeModule;
  } catch {
    cachedThree = depLoader.loadThree() as ThreeModule;
  }
  return cachedThree;
}

async function getManifoldWasm(): Promise<ManifoldWasmModule | null> {
  if (manifoldInitAttempted) return cachedManifold;
  manifoldInitAttempted = true;
  let mod: ManifoldModuleImport;
  try {
    mod = (await import('manifold-3d' as string)) as ManifoldModuleImport;
  } catch {
    try {
      mod = require('manifold-3d' as string) as ManifoldModuleImport;
    } catch {
      process.stderr.write('[scene_builder] manifold-3d module unavailable; CSG booleans degrade to grouped geometry\n');
      cachedManifold = null;
      return cachedManifold;
    }
  }
  const init = mod.default || mod;
  const wasm = await init();
  if (typeof wasm.setup === 'function') wasm.setup();
  cachedManifold = wasm;
  return cachedManifold;
}

async function getRoundedBoxGeometry(): Promise<RoundedBoxCtor | null> {
  if (roundedBoxAttempted) return cachedRoundedBox;
  roundedBoxAttempted = true;
  try {
    const mod = (await import('three/addons/geometries/RoundedBoxGeometry.js' as string)) as { RoundedBoxGeometry?: RoundedBoxCtor };
    cachedRoundedBox = mod.RoundedBoxGeometry || null;
  } catch {
    try {
      const mod = require('three/addons/geometries/RoundedBoxGeometry.js' as string) as { RoundedBoxGeometry?: RoundedBoxCtor };
      cachedRoundedBox = mod.RoundedBoxGeometry || null;
    } catch {
      cachedRoundedBox = null;
    }
  }
  return cachedRoundedBox;
}

function resolveSegments(explicit: unknown, fallback: number, polyFactor: number, minSegments = 6): number {
  const num = Number(explicit);
  const hasExplicit = Number.isFinite(num) && num > 0;
  const rawBase = hasExplicit ? num : fallback;
  const base = hasExplicit && polyFactor < 1
    ? Math.max(minSegments, Math.round(rawBase * polyFactor))
    : rawBase;
  const density = Math.sqrt(Math.max(0.12, polyFactor));
  const scaled = Math.round(base * density);
  const ceiling = Math.max(rawBase * 4, 64);
  return Math.max(minSegments, Math.min(ceiling, scaled));
}

function countSpecNodes(nodes: readonly SceneNodeSpec[] | undefined): number {
  if (!Array.isArray(nodes) || nodes.length === 0) return 1;
  let count = 0;
  for (const node of nodes) {
    if (node.csg && Array.isArray(node.csg.operands) && node.csg.operands.length > 0) {
      count += countSpecNodes(node.csg.operands);
    } else {
      count += 1;
    }
  }
  return Math.max(1, count);
}

function resolveTriangleBudget(targetPolycount: unknown): number | null {
  const raw = Number(targetPolycount);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return Math.min(POLYCOUNT_CEILING, Math.max(POLYCOUNT_FLOOR, Math.round(raw)));
}

function computePolyFactor(targetPolycount: unknown, nodeCount = 1): number {
  const tc = resolveTriangleBudget(targetPolycount) || 8000;
  const perNodeBudget = tc / Math.max(1, nodeCount);
  const factor = Math.sqrt(Math.max(180, perNodeBudget) / 1400);
  return Math.max(0.25, Math.min(10, factor));
}

function buildGeometry(
  THREE: ThreeModule,
  specGeom: SceneGeometrySpec | undefined,
  polyFactor = 1.0,
  style: { bevel?: number } | null = null,
  RoundedBoxClass: RoundedBoxCtor | null = null
): ThreeObject {
  const type = (specGeom && specGeom.type) || 'box';
  const p = (specGeom && specGeom.params) || {};

  switch (type) {
    case 'sphere':
      return new THREE.SphereGeometry(
        p.radius || 1,
        resolveSegments(p.widthSegments, 16, polyFactor, 8),
        resolveSegments(p.heightSegments, 12, polyFactor, 6)
      );
    case 'cylinder':
      return new THREE.CylinderGeometry(
        p.radiusTop !== undefined ? p.radiusTop : 1,
        p.radiusBottom !== undefined ? p.radiusBottom : 1,
        p.height || 1,
        resolveSegments(p.radialSegments, 16, polyFactor, 6)
      );
    case 'torus':
      return new THREE.TorusGeometry(
        p.radius || 1,
        p.tube || 0.4,
        resolveSegments(p.radialSegments, 16, polyFactor, 6),
        resolveSegments(p.tubularSegments, 36, polyFactor, 8)
      );
    case 'knot':
    case 'torusKnot':
      return new THREE.TorusKnotGeometry(
        p.radius || 1,
        p.tube || 0.4,
        resolveSegments(p.tubularSegments, 48, polyFactor, 12),
        resolveSegments(p.radialSegments, 12, polyFactor, 6),
        p.p || 2,
        p.q || 3
      );
    case 'cone':
      return new THREE.ConeGeometry(
        p.radius || 1,
        p.height || 1,
        resolveSegments(p.radialSegments, 16, polyFactor, 6)
      );
    case 'plane': {
      const segs = Math.max(1, Math.round(4 * Math.sqrt(Math.max(0.16, polyFactor))));
      return new THREE.PlaneGeometry(p.width || 1, p.height || 1, segs, segs);
    }
    case 'dodecahedron': {
      const detail = polyFactor < 0.7 ? 0 : Math.min(2, Math.max(0, Math.round(polyFactor - 1)));
      return new THREE.DodecahedronGeometry(p.radius || 1, p.detail !== undefined ? p.detail : detail);
    }
    case 'icosahedron': {
      const detail = polyFactor < 0.7 ? 0 : Math.min(2, Math.max(0, Math.round(polyFactor - 1)));
      return new THREE.IcosahedronGeometry(p.radius || 1, p.detail !== undefined ? p.detail : detail);
    }
    case 'capsule':
      return new THREE.CapsuleGeometry(
        p.radius || 1,
        p.length || 1,
        resolveSegments(p.capSegments, 6, polyFactor, 3),
        resolveSegments(p.radialSegments, 16, polyFactor, 6)
      );
    case 'lathe': {
      const rawProfile = (Array.isArray(p.profile) && p.profile.length >= 2) ? p.profile : [[0, 0], [0.5, 0.5], [0, 1.0]];
      const profile = rawProfile.map((pt: number[]) => new THREE.Vector2(pt[0], pt[1]));
      const segs = resolveSegments(p.radialSegments, 24, polyFactor, 6);
      return new THREE.LatheGeometry(profile, segs);
    }
    case 'tube': {
      const rawPoints = (Array.isArray(p.points) && p.points.length >= 2) ? p.points : [[0, 0, 0], [0, 1, 0]];
      const points = rawPoints.map((pt: number[]) => new THREE.Vector3(pt[0], pt[1], pt[2]));
      const curve = new THREE.CatmullRomCurve3(points);
      const tubSegs = resolveSegments(p.tubularSegments, 24, polyFactor, 8);
      const radSegs = resolveSegments(p.radialSegments, 10, polyFactor, 6);
      return new THREE.TubeGeometry(curve, tubSegs, p.radius || 0.1, radSegs, false);
    }
    case 'roundedBox':
    case 'roundedbox':
    case 'box':
    default: {
      const w = p.width || 1;
      const h = p.height || 1;
      const d = p.depth || 1;
      const segs = Math.max(1, Math.round(1.5 * Math.sqrt(Math.max(0.25, polyFactor))));
      const bevel = (style && typeof style.bevel === 'number') ? style.bevel : 0.06;
      if (bevel > 0 && RoundedBoxClass) {
        const radius = Math.min(w, h, d) * bevel;
        const bevelSegments = polyFactor < 0.7 ? 1 : Math.max(2, Math.min(5, Math.round(1 + polyFactor * 0.45)));
        try {
          return new RoundedBoxClass(w, h, d, bevelSegments, radius);
        } catch { /* intentional best-effort fallback: optional decoration omitted */ }
      }
      return new THREE.BoxGeometry(w, h, d, segs, segs, segs);
    }
  }
}

function buildMaterial(THREE: ThreeModule, specMat: SceneMaterialSpec | undefined): ThreeObject {
  const m = specMat || {};
  const isPhysical = m.type !== 'standard';
  const baseOpts: MaterialOptions = {
    color: new THREE.Color(m.color || '#6366f1'),
    roughness: typeof m.roughness === 'number' ? m.roughness : 0.3,
    metalness: typeof m.metalness === 'number' ? m.metalness : 0.2,
    wireframe: Boolean(m.wireframe)
  };

  if (m.emissive) {
    baseOpts.emissive = new THREE.Color(m.emissive);
    baseOpts.emissiveIntensity = typeof m.emissiveIntensity === 'number' ? m.emissiveIntensity : 1.0;
  }

  if (isPhysical) {
    if (typeof m.clearcoat === 'number') baseOpts.clearcoat = m.clearcoat;
    if (typeof m.clearcoatRoughness === 'number') baseOpts.clearcoatRoughness = m.clearcoatRoughness;
    if (typeof m.transmission === 'number') baseOpts.transmission = m.transmission;
    if (typeof m.ior === 'number') baseOpts.ior = m.ior;
    if (typeof m.sheen === 'number' && m.sheen > 0) {
      baseOpts.sheen = m.sheen;
      baseOpts.sheenRoughness = typeof m.sheenRoughness === 'number' ? m.sheenRoughness : 0.5;
      baseOpts.sheenColor = new THREE.Color(m.sheenColor || '#ffffff');
    }
    if (typeof m.subsurface === 'number' && m.subsurface > 0) {
      baseOpts.specularIntensity = Math.max(0.2, 1.0 - m.subsurface);
    }
    if (typeof m.opacity === 'number') {
      baseOpts.opacity = m.opacity;
      baseOpts.transparent = Boolean(m.transparent) || m.opacity < 1.0;
    }
    return new THREE.MeshPhysicalMaterial(baseOpts);
  }

  return new THREE.MeshStandardMaterial(baseOpts);
}

function disposeBuiltObjects(objects: readonly ThreeObject[]): void {
  for (const obj of objects) {
    const visit = (node: ThreeObject): void => {
      const geom = node.geometry as { dispose?: () => void } | undefined;
      if (geom && typeof geom.dispose === 'function') geom.dispose();
      const mat = node.material as { dispose?: () => void } | Array<{ dispose?: () => void }> | undefined;
      if (Array.isArray(mat)) {
        for (const m of mat) m?.dispose?.();
      } else if (mat && typeof mat.dispose === 'function') {
        mat.dispose();
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children as ThreeObject[]) visit(child);
      }
    };
    visit(obj);
  }
}

async function buildSceneNodesPass(params: {
  THREE: ThreeModule;
  wasm: ManifoldWasmModule | null;
  RoundedBoxClass: RoundedBoxCtor | null;
  style: { bevel?: number };
  nodes: readonly SceneNodeSpec[];
  polyFactor: number;
}): Promise<{
  objects: ThreeObject[];
  totalTriangles: number;
  totalMeshCount: number;
  hasOpenPlane: boolean;
}> {
  const { THREE, wasm, RoundedBoxClass, style, nodes, polyFactor } = params;
  const objects: ThreeObject[] = [];
  let totalTriangles = 0;
  let totalMeshCount = 0;
  let hasOpenPlane = false;

  for (const nodeSpec of nodes) {
    if (nodeSpec.csg) {
      const csgRes = await buildCsgNode(THREE, wasm, nodeSpec, polyFactor, {
        buildGeometry,
        buildMaterial,
        style,
        RoundedBoxClass
      });
      if (csgRes && csgRes.object) {
        objects.push(csgRes.object);
        totalTriangles += csgRes.triangles ?? 0;
        totalMeshCount += csgRes.meshCount ?? 0;
      }
      continue;
    }

    if (nodeSpec.geometry && nodeSpec.geometry.type === 'plane') {
      const planeW = Number(nodeSpec.geometry.params && nodeSpec.geometry.params.width) || 1;
      const planeH = Number(nodeSpec.geometry.params && nodeSpec.geometry.params.height) || 1;
      if (Math.max(planeW, planeH) > 1.5) continue;
      hasOpenPlane = true;
    }

    const rawGeom = buildGeometry(THREE, nodeSpec.geometry, polyFactor, style, RoundedBoxClass);
    const geomType = (nodeSpec.geometry && nodeSpec.geometry.type) || 'box';
    const geom = await geometryQuality.finalizeGeometry(THREE, rawGeom, {
      smooth: SMOOTH_PRIMITIVES.has(geomType),
      weld: rawGeom.index === null || rawGeom.index === undefined
    });
    const mat = buildMaterial(THREE, nodeSpec.material);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = nodeSpec.name || `mesh_${totalMeshCount}`;

    const pos = (nodeSpec.transform && nodeSpec.transform.position) || [0, 0, 0];
    const rot = (nodeSpec.transform && nodeSpec.transform.rotation) || [0, 0, 0];
    const scl = (nodeSpec.transform && nodeSpec.transform.scale) || [1, 1, 1];
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.rotation.set(rot[0], rot[1], rot[2]);
    mesh.scale.set(scl[0], scl[1], scl[2]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    objects.push(mesh);
    totalTriangles += calculateTriangles(geom);
    totalMeshCount += 1;
  }

  return { objects, totalTriangles, totalMeshCount, hasOpenPlane };
}

async function buildSceneFromSpec(sceneSpec: SceneSpec): Promise<BuiltSceneResult> {
  const THREE = await getThree();
  const wasm = await getManifoldWasm();
  const RoundedBoxClass = await getRoundedBoxGeometry();
  const style = sceneSpec.style || { bevel: 0.06 };
  const scene = new THREE.Scene();
  scene.name = sceneSpec.name || 'Scene';

  const nodes = sceneSpec.nodes || [];
  const nodeCount = countSpecNodes(nodes);
  const triangleBudget = resolveTriangleBudget(sceneSpec.target_polycount);
  let effectivePolyFactor = computePolyFactor(sceneSpec.target_polycount, nodeCount);
  let pass = await buildSceneNodesPass({
    THREE,
    wasm,
    RoundedBoxClass,
    style,
    nodes,
    polyFactor: effectivePolyFactor
  });

  let budgetClamped = false;
  for (let clampPass = 0; clampPass < 2 && triangleBudget !== null && pass.totalTriangles > triangleBudget; clampPass += 1) {
    const ratio = (triangleBudget * 0.90) / Math.max(1, pass.totalTriangles);
    const nextPolyFactor = Math.max(0.12, effectivePolyFactor * Math.sqrt(ratio) * 0.92);
    if (nextPolyFactor >= effectivePolyFactor * 0.98) break;
    disposeBuiltObjects(pass.objects);
    effectivePolyFactor = nextPolyFactor;
    pass = await buildSceneNodesPass({
      THREE,
      wasm,
      RoundedBoxClass,
      style,
      nodes,
      polyFactor: effectivePolyFactor
    });
    budgetClamped = true;
  }

  for (const obj of pass.objects) {
    scene.add(obj as Record<string, unknown>);
  }

  const geometryValidation = geometryQuality.validateSceneGeometry(scene, {
    requireWatertight: !pass.hasOpenPlane
  });

  for (const l of sceneSpec.lights || []) {
    const col = new THREE.Color(l.color || '#ffffff');
    const intensity = typeof l.intensity === 'number' ? l.intensity : 1.5;
    let light: ThreeLightObject;

    if (l.type === 'ambient') {
      light = new THREE.DirectionalLight(col, intensity * 0.6);
      light.position.set(0, 8, 0);
    } else if (l.type === 'point') {
      light = new THREE.PointLight(col, intensity);
      const pos = l.position || [0, 2, 0];
      light.position.set(pos[0], pos[1], pos[2]);
    } else {
      light = new THREE.DirectionalLight(col, intensity);
      const pos = l.position || [2, 4, 3];
      light.position.set(pos[0], pos[1], pos[2]);
    }

    if (light.target && light.target.isObject3D) {
      light.target.position?.set(0, 0, -1);
      if (light.target.matrixAutoUpdate !== undefined) light.target.updateMatrix?.();
      light.add(light.target);
    }
    scene.add(light);
  }

  const camSpec = sceneSpec.camera || {};
  const fov = camSpec.fov || 45;
  const camera = new THREE.PerspectiveCamera(fov, 1.0, 0.1, 1000);
  const cPos = camSpec.position || [0, 1.5, 3.5];
  camera.position.set(cPos[0], cPos[1], cPos[2]);
  const target = camSpec.target || [0, 0, 0];
  camera.lookAt(new THREE.Vector3(target[0], target[1], target[2]));

  return {
    scene,
    camera,
    triangleCount: pass.totalTriangles,
    vertexCount: geometryValidation.totalVertices,
    meshCount: pass.totalMeshCount,
    triangleBudget,
    budgetClamped,
    geometryValidation
  };
}

export { buildGeometry, buildMaterial, buildSceneFromSpec, getManifoldWasm };
