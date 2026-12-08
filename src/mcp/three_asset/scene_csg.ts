'use strict';

import * as geometryQuality from './geometry_quality';

function calculateTriangles(geometry: Record<string, any> | null | undefined): number {
  if (!geometry) return 0;
  if (geometry.index) return Math.floor(geometry.index.count / 3);
  if (geometry.attributes && geometry.attributes.position) return Math.floor(geometry.attributes.position.count / 3);
  return 0;
}

function createManifoldPrimitive(wasm: Record<string, any>, nodeSpec: Record<string, any>): unknown {
  const M = wasm.Manifold;
  const geom = nodeSpec.geometry || {};
  const type = geom.type || 'box';
  const p = geom.params || {};

  let manifold = null;
  switch (type) {
    case 'sphere':
      manifold = M.sphere(p.radius || 1, Math.max(12, p.widthSegments || 24));
      break;
    case 'cylinder':
      manifold = M.cylinder(
        p.height || 1,
        p.radiusBottom !== undefined ? p.radiusBottom : 1,
        p.radiusTop !== undefined ? p.radiusTop : 1,
        Math.max(12, p.radialSegments || 24),
        true
      );
      break;
    case 'cone':
      manifold = M.cylinder(p.height || 1, p.radius || 1, 0, Math.max(12, p.radialSegments || 24), true);
      break;
    case 'box':
    default:
      manifold = M.cube([p.width || 1, p.height || 1, p.depth || 1], true);
      break;
  }

  const trans = nodeSpec.transform || {};
  const scl = trans.scale || [1, 1, 1];
  const rot = trans.rotation || [0, 0, 0];
  const pos = trans.position || [0, 0, 0];

  if (scl[0] !== 1 || scl[1] !== 1 || scl[2] !== 1) {
    manifold = manifold.scale(scl);
  }
  if (rot[0] !== 0 || rot[1] !== 0 || rot[2] !== 0) {
    const rotDeg = [rot[0] * (180 / Math.PI), rot[1] * (180 / Math.PI), rot[2] * (180 / Math.PI)];
    manifold = manifold.rotate(rotDeg);
  }
  if (pos[0] !== 0 || pos[1] !== 0 || pos[2] !== 0) {
    manifold = manifold.translate(pos);
  }

  return manifold;
}

function manifoldMeshToThreeGeometry(THREE: Record<string, any>, mMesh: { vertProperties: ArrayLike<number>; triVerts: ArrayLike<number>; numProp?: number }): unknown {
  const geom = new THREE.BufferGeometry();
  const numProp = mMesh.numProp || 3;
  const numVert = Math.floor(mMesh.vertProperties.length / numProp);
  const positions = new Float32Array(numVert * 3);

  for (let i = 0; i < numVert; i++) {
    positions[i * 3 + 0] = mMesh.vertProperties[i * numProp + 0];
    positions[i * 3 + 1] = mMesh.vertProperties[i * numProp + 1];
    positions[i * 3 + 2] = mMesh.vertProperties[i * numProp + 2];
  }

  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  if (mMesh.triVerts) {
    geom.setIndex(new THREE.BufferAttribute(new Uint32Array(mMesh.triVerts), 1));
  }
  geometryQuality.pruneDegenerateTriangles(geom);
  geom.computeVertexNormals();
  geometryQuality.ensureUv(geom);
  return geom;
}

interface CsgSolid {
  isEmpty(): boolean;
  getMesh(): { vertProperties: ArrayLike<number>; triVerts: ArrayLike<number>; numProp?: number };
  subtract(other: CsgSolid): CsgSolid;
  intersect(other: CsgSolid): CsgSolid;
  add(other: CsgSolid): CsgSolid;
}

function combineManifolds(current: CsgSolid | null, next: CsgSolid, op: string): CsgSolid {
  if (!current) return next;
  if (op === 'subtract') return current.subtract(next);
  if (op === 'intersect') return current.intersect(next);
  return current.add(next);
}

async function resolveOperandManifold(
  THREE: Record<string, any>,
  wasm: Record<string, any>,
  opNode: Record<string, any>,
  polyFactor: number,
  builders: Record<string, any>
): Promise<{ manifold: CsgSolid; material: null } | null> {
  if (opNode.csg) {
    const subResult = await buildCsgNode(THREE, wasm, opNode, polyFactor, builders);
    if (subResult?.object?.isMesh && subResult.object.userData?.manifold) {
      return { manifold: subResult.object.userData.manifold as CsgSolid, material: null };
    }
    return null;
  }
  return {
    manifold: createManifoldPrimitive(wasm, opNode) as CsgSolid,
    material: opNode.material || null
  };
}

async function buildGroupFallback(
  THREE: Record<string, any>,
  wasm: Record<string, any> | null,
  nodeSpec: Record<string, any>,
  polyFactor: number,
  builders: Record<string, any>
): Promise<CsgBuildResult> {
  const group = new THREE.Group();
  group.name = nodeSpec.name || 'group';
  let totalTriangles = 0;
  let meshCount = 0;

  const operands = (nodeSpec.csg && nodeSpec.csg.operands) || [];
  for (const opNode of operands) {
    if (opNode.csg) {
      const sub = await buildCsgNode(THREE, wasm, opNode, polyFactor, builders);
      if (sub && sub.object) {
        group.add(sub.object);
        totalTriangles += sub.triangles || 0;
        meshCount += sub.meshCount || 0;
      }
    } else {
      const rawGeom = builders.buildGeometry(THREE, opNode.geometry, polyFactor, builders.style, builders.RoundedBoxClass);
      const geom = await geometryQuality.finalizeGeometry(THREE, rawGeom, {
        smooth: true,
        weld: rawGeom.index === null || rawGeom.index === undefined
      });
      const mat = builders.buildMaterial(THREE, opNode.material);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.name = opNode.name || 'group_item';

      const pos = (opNode.transform && opNode.transform.position) || [0, 0, 0];
      const rot = (opNode.transform && opNode.transform.rotation) || [0, 0, 0];
      const scl = (opNode.transform && opNode.transform.scale) || [1, 1, 1];

      mesh.position.set(pos[0], pos[1], pos[2]);
      mesh.rotation.set(rot[0], rot[1], rot[2]);
      mesh.scale.set(scl[0], scl[1], scl[2]);

      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      totalTriangles += calculateTriangles(geom);
      meshCount += 1;
    }
  }

  return { object: group, triangles: totalTriangles, meshCount };
}

interface CsgBuildResult {
  object?: Record<string, any>;
  manifold?: CsgSolid;
  triangles?: number;
  meshCount?: number;
  [key: string]: unknown;
}

async function buildCsgNode(
  THREE: Record<string, any>,
  wasm: Record<string, any> | null,
  nodeSpec: Record<string, any>,
  polyFactor: number,
  builders: Record<string, any>
): Promise<CsgBuildResult> {
  const op = (nodeSpec.csg && nodeSpec.csg.op) || 'union';
  const operands = (nodeSpec.csg && nodeSpec.csg.operands) || [];

  if (op === 'group' || !wasm || operands.length === 0) {
    return buildGroupFallback(THREE, wasm, nodeSpec, polyFactor, builders);
  }

  try {
    let resultManifold = null;
    let baseMaterialSpec = null;

    for (let i = 0; i < operands.length; i++) {
      const opNode = operands[i];
      const resolved = await resolveOperandManifold(THREE, wasm, opNode, polyFactor, builders);
      if (!resolved) {
        return buildGroupFallback(THREE, wasm, nodeSpec, polyFactor, builders);
      }
      if (!baseMaterialSpec && resolved.material) {
        baseMaterialSpec = resolved.material;
      }
      resultManifold = combineManifolds(resultManifold, resolved.manifold, op);
    }

    if (!resultManifold || resultManifold.isEmpty()) {
      return buildGroupFallback(THREE, wasm, nodeSpec, polyFactor, builders);
    }

    const mMesh = resultManifold.getMesh();
    const geom = manifoldMeshToThreeGeometry(THREE, mMesh);
    const mat = builders.buildMaterial(THREE, baseMaterialSpec || { color: '#64748b' });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.name = nodeSpec.name || `csg_${op}`;
    mesh.userData.manifold = resultManifold;
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    return { object: mesh, triangles: calculateTriangles(geom as Record<string, any>), meshCount: 1 };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[scene_builder] CSG boolean "${op}" fallback to THREE.Group: ${detail}\n`);
    return buildGroupFallback(THREE, wasm, nodeSpec, polyFactor, builders);
  }
}

export { calculateTriangles, buildCsgNode };
