/**
 * Procedural Three.js Scene Builder from validated scene specification.
 * Supports CSG booleans via manifold-3d WASM with graceful THREE.Group fallback.
 */

import * as depLoader from './dep_loader';
import * as geometryQuality from './geometry_quality';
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
  meshCount: number;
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

function resolveSegments(explicit: unknown, fallback: number, polyFactor: number): number {
  const num = Number(explicit);
  const base = Number.isFinite(num) && num > 0 ? num : fallback;
  const density = Math.sqrt(Math.max(0.25, polyFactor));
  const scaled = Math.round(base * density);
  const ceiling = Math.max(base * 8, 64);
  return Math.max(6, Math.min(ceiling, scaled));
}

function computePolyFactor(targetPolycount: unknown): number {
  const tc = Number(targetPolycount) || 8000;
  const factor = Math.sqrt(Math.max(800, tc) / 1000);
  return Math.max(0.8, Math.min(12, factor));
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
        Math.max(8, resolveSegments(p.widthSegments, 16, polyFactor)),
        Math.max(6, resolveSegments(p.heightSegments, 12, polyFactor))
      );
    case 'cylinder':
      return new THREE.CylinderGeometry(
        p.radiusTop !== undefined ? p.radiusTop : 1,
        p.radiusBottom !== undefined ? p.radiusBottom : 1,
        p.height || 1,
        Math.max(6, resolveSegments(p.radialSegments, 16, polyFactor))
      );
    case 'torus':
      return new THREE.TorusGeometry(
        p.radius || 1,
        p.tube || 0.4,
        Math.max(6, resolveSegments(p.radialSegments, 16, polyFactor)),
        Math.max(8, resolveSegments(p.tubularSegments, 64, polyFactor))
      );
    case 'torusKnot':
      return new THREE.TorusKnotGeometry(
        p.radius || 1,
        p.tube || 0.4,
        Math.max(8, resolveSegments(p.tubularSegments, 64, polyFactor)),
        Math.max(6, resolveSegments(p.radialSegments, 16, polyFactor)),
        p.p || 2,
        p.q || 3
      );
    case 'cone':
      return new THREE.ConeGeometry(
        p.radius || 1,
        p.height || 1,
        Math.max(6, resolveSegments(p.radialSegments, 16, polyFactor))
      );
    case 'plane': {
      const segs = Math.max(2, Math.round(8 * Math.sqrt(Math.max(0.25, polyFactor))));
      return new THREE.PlaneGeometry(p.width || 1, p.height || 1, segs, segs);
    }
    case 'dodecahedron': {
      const detail = Math.min(3, Math.max(0, Math.round(polyFactor - 1)));
      return new THREE.DodecahedronGeometry(p.radius || 1, p.detail !== undefined ? p.detail : detail);
    }
    case 'icosahedron': {
      const detail = Math.min(3, Math.max(0, Math.round(polyFactor - 1)));
      return new THREE.IcosahedronGeometry(p.radius || 1, p.detail !== undefined ? p.detail : detail);
    }
    case 'capsule':
      return new THREE.CapsuleGeometry(
        p.radius || 1,
        p.length || 1,
        Math.max(4, resolveSegments(p.capSegments, 8, polyFactor)),
        Math.max(6, resolveSegments(p.radialSegments, 16, polyFactor))
      );
    case 'lathe': {
      const rawProfile = (Array.isArray(p.profile) && p.profile.length >= 2) ? p.profile : [[0, 0], [0.5, 0.5], [0, 1.0]];
      const profile = rawProfile.map((pt: number[]) => new THREE.Vector2(pt[0], pt[1]));
      const segs = Math.max(6, resolveSegments(p.radialSegments, 24, polyFactor));
      return new THREE.LatheGeometry(profile, segs);
    }
    case 'tube': {
      const rawPoints = (Array.isArray(p.points) && p.points.length >= 2) ? p.points : [[0, 0, 0], [0, 1, 0]];
      const points = rawPoints.map((pt: number[]) => new THREE.Vector3(pt[0], pt[1], pt[2]));
      const curve = new THREE.CatmullRomCurve3(points);
      const tubSegs = Math.max(8, resolveSegments(p.tubularSegments, 32, polyFactor));
      const radSegs = Math.max(6, resolveSegments(p.radialSegments, 12, polyFactor));
      return new THREE.TubeGeometry(curve, tubSegs, p.radius || 0.1, radSegs, false);
    }
    case 'box':
    default: {
      const w = p.width || 1;
      const h = p.height || 1;
      const d = p.depth || 1;
      const segs = Math.max(1, Math.round(2 * Math.sqrt(Math.max(0.25, polyFactor))));
      const bevel = (style && typeof style.bevel === 'number') ? style.bevel : 0.06;
      if (bevel > 0 && RoundedBoxClass) {
        const radius = Math.min(w, h, d) * bevel;
        const bevelSegments = Math.max(2, Math.min(6, Math.round(1 + polyFactor * 0.5)));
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

async function buildSceneFromSpec(sceneSpec: SceneSpec): Promise<BuiltSceneResult> {
  const THREE = await getThree();
  const wasm = await getManifoldWasm();
  const RoundedBoxClass = await getRoundedBoxGeometry();
  const style = sceneSpec.style || { bevel: 0.06 };
  const scene = new THREE.Scene();
  scene.name = sceneSpec.name || 'Scene';

  const polyFactor = computePolyFactor(sceneSpec.target_polycount);
  let totalTriangles = 0;
  let totalMeshCount = 0;

  for (const nodeSpec of sceneSpec.nodes || []) {
    if (nodeSpec.csg) {
      const csgRes = await buildCsgNode(THREE, wasm, nodeSpec, polyFactor, { buildGeometry, buildMaterial });
      if (csgRes && csgRes.object) {
        scene.add(csgRes.object);
        totalTriangles += csgRes.triangles ?? 0;
        totalMeshCount += csgRes.meshCount ?? 0;
      }
      continue;
    }

    if (nodeSpec.geometry && nodeSpec.geometry.type === 'plane') {
      const planeW = Number(nodeSpec.geometry.params && nodeSpec.geometry.params.width) || 1;
      const planeH = Number(nodeSpec.geometry.params && nodeSpec.geometry.params.height) || 1;
      if (Math.max(planeW, planeH) > 1.5) continue;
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

    scene.add(mesh);
    totalTriangles += calculateTriangles(geom);
    totalMeshCount += 1;
  }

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

  return { scene, camera, triangleCount: totalTriangles, meshCount: totalMeshCount };
}

export { buildGeometry, buildMaterial, buildSceneFromSpec, getManifoldWasm };
