/**
 * Declarative Threlte anime studio shader, cel-shading, inverted-hull ink outline,
 * dynamic lighting preset, and smooth orbit-camera transition utilities for studio3d.
 */
import * as THREE from 'three';

export type StudioLightingPresetId = 'studio' | 'anime-cel' | 'sunset' | 'cyberpunk';
export type StudioCameraPresetId = 'hero' | 'front' | 'side' | 'back' | 'top';

export interface StudioLightPreset {
  id: StudioLightingPresetId;
  label: string;
  bg: number;
  ambient: [number, number];
  hemi: [number, number, number];
  key: [number, number, [number, number, number]];
  fill: [number, number, [number, number, number]];
  rim: [number, number, [number, number, number]];
  gridPrimary: number;
  gridSecondary: number;
  outlineHex: number;
}

export interface StudioCameraPose {
  id: StudioCameraPresetId;
  label: string;
  position: [number, number, number];
  target: [number, number, number];
}

export const STUDIO_LIGHT_PRESETS: Record<StudioLightingPresetId, StudioLightPreset> = {
  studio: {
    id: 'studio',
    label: 'Studio',
    bg: 0x0f172a,
    ambient: [0xffffff, 0.72],
    hemi: [0xe0f2fe, 0x1e293b, 0.55],
    key: [0xffffff, 2.05, [5, 10, 7]],
    fill: [0x38bdf8, 1.05, [-5, 5, -4]],
    rim: [0x818cf8, 1.55, [0, 7, -8]],
    gridPrimary: 0x0284c7,
    gridSecondary: 0x1e293b,
    outlineHex: 0x0b1120
  },
  'anime-cel': {
    id: 'anime-cel',
    label: 'Anime Cel',
    bg: 0x111827,
    ambient: [0xfffbeb, 0.85],
    hemi: [0xfef3c7, 0x312e81, 0.7],
    key: [0xfff7ed, 2.5, [6, 9, 6]],
    fill: [0x60a5fa, 1.25, [-6, 4, 3]],
    rim: [0xf472b6, 2.1, [-2, 6, -7]],
    gridPrimary: 0x38bdf8,
    gridSecondary: 0x1e1b4b,
    outlineHex: 0x090d16
  },
  sunset: {
    id: 'sunset',
    label: 'Sunset',
    bg: 0x1a0b1e,
    ambient: [0xffedd5, 0.62],
    hemi: [0xfdba74, 0x3b0764, 0.58],
    key: [0xf97316, 2.45, [6, 8, 5]],
    fill: [0xc084fc, 1.25, [-6, 4, -4]],
    rim: [0xfde047, 1.7, [0, 6, -8]],
    gridPrimary: 0xf97316,
    gridSecondary: 0x3b0764,
    outlineHex: 0x18081e
  },
  cyberpunk: {
    id: 'cyberpunk',
    label: 'Cyberpunk',
    bg: 0x060913,
    ambient: [0x06b6d4, 0.52],
    hemi: [0x22d3ee, 0x4c0519, 0.62],
    key: [0x22d3ee, 2.3, [5, 9, 6]],
    fill: [0xf43f5e, 1.85, [-6, 5, -4]],
    rim: [0xa855f7, 2.0, [0, 7, -8]],
    gridPrimary: 0x06b6d4,
    gridSecondary: 0x2e1065,
    outlineHex: 0x020617
  }
};

export const CAMERA_ANGLE_PRESETS: Record<StudioCameraPresetId, StudioCameraPose> = {
  hero: { id: 'hero', label: 'Hero', position: [1.6, 1.45, 3.35], target: [0, 0.72, 0] },
  front: { id: 'front', label: 'Front', position: [0, 0.95, 3.85], target: [0, 0.72, 0] },
  side: { id: 'side', label: 'Side', position: [3.85, 0.95, 0], target: [0, 0.72, 0] },
  back: { id: 'back', label: 'Back', position: [0, 0.95, -3.85], target: [0, 0.72, 0] },
  top: { id: 'top', label: 'Top', position: [0, 4.35, 0.35], target: [0, 0.65, 0] }
};

export function resolveStudioPreset(id: string | null | undefined): StudioLightPreset {
  const key = String(id || 'studio').trim().toLowerCase() as StudioLightingPresetId;
  return STUDIO_LIGHT_PRESETS[key] || STUDIO_LIGHT_PRESETS.studio;
}

export function resolveCameraPreset(id: string | null | undefined): StudioCameraPose {
  const key = String(id || 'hero').trim().toLowerCase() as StudioCameraPresetId;
  return CAMERA_ANGLE_PRESETS[key] || CAMERA_ANGLE_PRESETS.hero;
}

export function createAnimeToonGradient(steps = 4): THREE.DataTexture {
  const count = Math.max(2, Math.min(8, Math.round(steps || 4)));
  const data = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const shade = Math.round(48 + (i / (count - 1)) * 207);
    data[i * 4] = shade;
    data[i * 4 + 1] = shade;
    data[i * 4 + 2] = shade;
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, count, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export function createInvertedHullOutlineMaterial(colorHex = 0x0b1120, thickness = 0.022): THREE.ShaderMaterial {
  const safeThickness = Math.max(0.002, Math.min(0.12, thickness || 0.022));
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: true,
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uThickness: { value: safeThickness }
    },
    vertexShader: `
      uniform float uThickness;
      void main() {
        vec3 extruded = position + normalize(normal) * uThickness;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(extruded, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      void main() {
        gl_FragColor = vec4(uColor, 1.0);
      }
    `
  });
}

interface SourceMaterialLike {
  color?: THREE.Color;
  map?: THREE.Texture | null;
  emissive?: THREE.Color;
  emissiveIntensity?: number;
  emissiveMap?: THREE.Texture | null;
  transparent?: boolean;
  opacity?: number;
  wireframe?: boolean;
}

function buildToonFromSource(sourceMat: SourceMaterialLike | null | undefined, gradientMap: THREE.DataTexture, wireframe: boolean): THREE.MeshToonMaterial {
  const color = sourceMat?.color ? sourceMat.color.clone() : new THREE.Color(0x94a3b8);
  const toon = new THREE.MeshToonMaterial({
    color,
    map: sourceMat?.map || null,
    emissive: sourceMat?.emissive ? sourceMat.emissive.clone() : new THREE.Color(0x000000),
    emissiveIntensity: typeof sourceMat?.emissiveIntensity === 'number' ? sourceMat.emissiveIntensity : 1,
    emissiveMap: sourceMat?.emissiveMap || null,
    gradientMap,
    wireframe,
    transparent: Boolean(sourceMat?.transparent),
    opacity: typeof sourceMat?.opacity === 'number' ? sourceMat.opacity : 1
  });
  toon.userData.__isAnimeToon = true;
  return toon;
}

function setWireframeOnMaterial(mat: THREE.Material | THREE.Material[] | null | undefined, wireframe: boolean) {
  if (!mat) return;
  if (Array.isArray(mat)) {
    mat.forEach((m) => { if (m && 'wireframe' in m) (m as SourceMaterialLike).wireframe = wireframe; });
  } else if ('wireframe' in mat) {
    (mat as SourceMaterialLike).wireframe = wireframe;
  }
}

export function applyAnimeShadingMode(
  root: THREE.Object3D | null,
  options: {
    celShading: boolean;
    inkOutline: boolean;
    wireframe: boolean;
    gradientMap: THREE.DataTexture;
    outlineMaterial: THREE.ShaderMaterial;
  }
): void {
  if (!root) return;
  const meshes: THREE.Mesh[] = [];
  root.traverse((child: THREE.Object3D) => {
    const maybeMesh = child as THREE.Mesh;
    if (maybeMesh.isMesh && !child.userData?.__animeOutline) {
      meshes.push(maybeMesh);
    }
  });

  for (const mesh of meshes) {
    if (!mesh.userData.__origMaterial) {
      mesh.userData.__origMaterial = mesh.material;
    }

    if (options.celShading) {
      if (!mesh.userData.__toonMaterial) {
        const orig = mesh.userData.__origMaterial as SourceMaterialLike | SourceMaterialLike[];
        mesh.userData.__toonMaterial = Array.isArray(orig)
          ? orig.map((m) => buildToonFromSource(m, options.gradientMap, options.wireframe))
          : buildToonFromSource(orig, options.gradientMap, options.wireframe);
      }
      mesh.material = mesh.userData.__toonMaterial;
    } else {
      mesh.material = mesh.userData.__origMaterial;
    }
    setWireframeOnMaterial(mesh.material, options.wireframe);

    let outlineMesh = mesh.children.find((c) => c.userData?.__animeOutline) as THREE.Mesh | undefined;
    if (options.inkOutline && !options.wireframe) {
      if (!outlineMesh && mesh.geometry) {
        outlineMesh = new THREE.Mesh(mesh.geometry, options.outlineMaterial);
        outlineMesh.userData.__animeOutline = true;
        outlineMesh.renderOrder = -1;
        mesh.add(outlineMesh);
      }
      if (outlineMesh) {
        outlineMesh.material = options.outlineMaterial;
        outlineMesh.visible = true;
      }
    } else if (outlineMesh) {
      outlineMesh.visible = false;
    }
  }
}

export function lerpCameraPose(
  pos: THREE.Vector3,
  target: THREE.Vector3,
  desiredPos: [number, number, number],
  desiredTarget: [number, number, number],
  alpha: number
): boolean {
  const k = Math.max(0.01, Math.min(1, Number.isFinite(alpha) ? alpha : 0.12));
  const goalPos = new THREE.Vector3(desiredPos[0], desiredPos[1], desiredPos[2]);
  const goalTarget = new THREE.Vector3(desiredTarget[0], desiredTarget[1], desiredTarget[2]);
  pos.lerp(goalPos, k);
  target.lerp(goalTarget, k);
  const done = pos.distanceTo(goalPos) < 0.01 && target.distanceTo(goalTarget) < 0.01;
  if (done) {
    pos.copy(goalPos);
    target.copy(goalTarget);
  }
  return done;
}
