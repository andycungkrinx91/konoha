'use strict';

/**
 * Procedural multi-part 3D scene synthesizers for everyday objects (spoon/utensils,
 * house/architecture, tree/foliage) so arbitrary common prompts always produce
 * recognizable articulated multi-part geometry rather than a fallback box.
 */

import type { SynthesizedPalette, SynthesizedSceneSpec } from './prompt_synthesizer';

function buildStudioLights(accent: string) {
  return [
    { type: 'ambient', color: '#ffffff', intensity: 0.85 },
    { type: 'directional', color: '#fef9c3', intensity: 2.3, position: [3, 5, 4] as [number, number, number] },
    { type: 'point', color: accent || '#cbd5e1', intensity: 1.3, position: [-2.5, 2.2, 2.0] as [number, number, number] }
  ];
}

export function synthesizeSpoonSpec(
  name: string,
  palette: SynthesizedPalette,
  polycount: number,
  promptLower: string
): SynthesizedSceneSpec {
  const hasExplicitColor = /\b(red|blue|green|gold|golden|black|white|wood|wooden|copper|bronze|pink|purple|yellow)\b/i.test(promptLower);
  const isWood = /\b(wood|wooden|bamboo|oak)\b/i.test(promptLower);
  const bodyColor = isWood ? '#a16207' : hasExplicitColor ? palette.primary : '#e2e8f0';
  const metalness = isWood ? 0.05 : hasExplicitColor ? Math.max(0.4, palette.metalness) : 0.94;
  const roughness = isWood ? 0.62 : hasExplicitColor ? Math.min(0.45, palette.roughness) : 0.16;

  return {
    name: name || 'ArtisanSpoon',
    archetype: 'game-prop',
    target_polycount: polycount || 10000,
    camera: { position: [0, 1.35, 2.2], fov: 38, target: [0, 0.15, 0] },
    lights: buildStudioLights(palette.accent),
    nodes: [
      {
        name: 'spoon_bowl',
        part: { primitive: 'sphere', size: [0.34, 0.11, 0.48], position: [0, 0.12, 0.62], modifiers: { subsurf: 1 } },
        geometry: { type: 'sphere', params: { radius: 0.22, widthSegments: 32, heightSegments: 24 } },
        material: { type: 'physical', color: bodyColor, roughness, metalness, clearcoat: 0.85 },
        transform: { position: [0, 0.12, 0.62], rotation: [0.06, 0, 0], scale: [0.78, 0.26, 1.08] }
      },
      {
        name: 'bowl_rim',
        part: { primitive: 'torus', size: [0.34, 0.04, 0.46], position: [0, 0.16, 0.62], parent: 'spoon_bowl' },
        geometry: { type: 'torus', params: { radius: 0.19, tube: 0.022, radialSegments: 16, tubularSegments: 36 } },
        material: { type: 'physical', color: bodyColor, roughness: Math.max(0.08, roughness - 0.04), metalness, clearcoat: 0.9 },
        transform: { position: [0, 0.16, 0.62], rotation: [1.5708, 0, 0], scale: [0.82, 1.1, 0.55] }
      },
      {
        name: 'spoon_neck',
        part: { primitive: 'cylinder', size: [0.06, 0.04, 0.36], position: [0, 0.17, 0.24], parent: 'spoon_bowl' },
        geometry: { type: 'cylinder', params: { radiusTop: 0.032, radiusBottom: 0.024, height: 0.38, radialSegments: 24 } },
        material: { type: 'physical', color: bodyColor, roughness, metalness, clearcoat: 0.85 },
        transform: { position: [0, 0.17, 0.24], rotation: [1.48, 0, 0], scale: [1.15, 1, 0.58] }
      },
      {
        name: 'spoon_handle',
        part: { primitive: 'roundedBox', size: [0.09, 0.035, 0.92], position: [0, 0.21, -0.36], parent: 'spoon_neck' },
        geometry: { type: 'roundedBox', params: { width: 0.085, height: 0.032, depth: 0.92, radius: 0.012 } },
        material: { type: 'physical', color: bodyColor, roughness, metalness, clearcoat: 0.85 },
        transform: { position: [0, 0.21, -0.36], rotation: [-0.04, 0, 0], scale: [1, 1, 1] }
      },
      {
        name: 'handle_finial',
        part: { primitive: 'sphere', size: [0.12, 0.04, 0.18], position: [0, 0.23, -0.84], parent: 'spoon_handle' },
        geometry: { type: 'sphere', params: { radius: 0.068, widthSegments: 24, heightSegments: 16 } },
        material: { type: 'physical', color: bodyColor, roughness, metalness, clearcoat: 0.9 },
        transform: { position: [0, 0.23, -0.84], rotation: [0, 0, 0], scale: [0.95, 0.36, 1.35] }
      },
      {
        name: 'handle_collar',
        part: { primitive: 'torus', size: [0.09, 0.04, 0.06], position: [0, 0.19, 0.06], parent: 'spoon_neck' },
        geometry: { type: 'torus', params: { radius: 0.044, tube: 0.012, radialSegments: 14, tubularSegments: 24 } },
        material: { type: 'physical', color: '#cbd5e1', roughness: 0.14, metalness: 0.95 },
        transform: { position: [0, 0.19, 0.06], rotation: [0, 0, 0], scale: [1.05, 0.65, 1] }
      }
    ]
  };
}

function sceneEnvelope(
  name: string,
  fallbackName: string,
  archetype: string,
  polycount: number,
  camera: { position: [number, number, number]; fov: number; target: [number, number, number] },
  lightAccent: string,
  nodes: SynthesizedSceneSpec['nodes']
): SynthesizedSceneSpec {
  return {
    name: name || fallbackName,
    archetype,
    target_polycount: polycount || 14000,
    camera,
    lights: buildStudioLights(lightAccent),
    nodes
  };
}

function groundTransform(yPos: number) {
  return { position: [0, yPos, 0] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] };
}

function buildWindowNode(name: string, xPos: number) {
  return {
    name,
    part: { primitive: 'roundedBox', size: [0.28, 0.28, 0.05], position: [xPos, 0.64, 0.58], parent: 'main_walls' },
    geometry: { type: 'roundedBox', params: { width: 0.28, height: 0.28, depth: 0.05, radius: 0.01 } },
    material: { type: 'physical', color: '#38bdf8', roughness: 0.12, metalness: 0.15, transmission: 0.55 },
    transform: { position: [xPos, 0.64, 0.58] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] }
  };
}

export function synthesizeHouseSpec(
  name: string,
  palette: SynthesizedPalette,
  polycount: number,
  promptLower: string
): SynthesizedSceneSpec {
  const hasColor = /\b(red|blue|green|yellow|white|black|purple|orange|pink|gold)\b/i.test(promptLower);
  const wallColor = hasColor ? palette.primary : '#f1f5f9';
  const roofColor = /\b(blue|green|black|gold)\b/i.test(promptLower) ? palette.accent : '#b91c1c';

  return sceneEnvelope(name, 'ArchitecturalHouse', 'building', polycount, { position: [2.2, 1.7, 2.8], fov: 40, target: [0, 0.65, 0] }, '#fde68a', [
      {
        name: 'foundation_plinth',
        part: { primitive: 'roundedBox', size: [1.56, 0.14, 1.26], position: [0, 0.07, 0] },
        geometry: { type: 'roundedBox', params: { width: 1.56, height: 0.14, depth: 1.26, radius: 0.02 } },
        material: { type: 'physical', color: '#64748b', roughness: 0.78, metalness: 0.08 },
        transform: groundTransform(0.07)
      },
      {
        name: 'main_walls',
        part: { primitive: 'roundedBox', size: [1.44, 0.88, 1.14], position: [0, 0.58, 0], parent: 'foundation_plinth' },
        geometry: { type: 'roundedBox', params: { width: 1.44, height: 0.88, depth: 1.14, radius: 0.025 } },
        material: { type: 'physical', color: wallColor, roughness: 0.62, metalness: 0.04 },
        transform: { position: [0, 0.58, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
      },
      {
        name: 'pitched_roof',
        part: { primitive: 'cone', size: [1.72, 0.62, 1.38], position: [0, 1.32, 0], parent: 'main_walls' },
        geometry: { type: 'cone', params: { radius: 1.05, height: 0.62, radialSegments: 4 } },
        material: { type: 'physical', color: roofColor, roughness: 0.52, metalness: 0.12 },
        transform: { position: [0, 1.32, 0], rotation: [0, 0.7854, 0], scale: [1.14, 1, 0.94] }
      },
      {
        name: 'chimney_stack',
        part: { primitive: 'box', size: [0.18, 0.44, 0.18], position: [0.42, 1.42, -0.22], parent: 'pitched_roof' },
        geometry: { type: 'box', params: { width: 0.18, height: 0.44, depth: 0.18 } },
        material: { type: 'physical', color: '#7f1d1d', roughness: 0.76, metalness: 0.05 },
        transform: { position: [0.42, 1.42, -0.22], rotation: [0, 0, 0], scale: [1, 1, 1] }
      },
      {
        name: 'front_door',
        part: { primitive: 'roundedBox', size: [0.28, 0.54, 0.06], position: [0, 0.41, 0.58], parent: 'main_walls' },
        geometry: { type: 'roundedBox', params: { width: 0.28, height: 0.54, depth: 0.06, radius: 0.01 } },
        material: { type: 'physical', color: '#78350f', roughness: 0.55, metalness: 0.08 },
        transform: { position: [0, 0.41, 0.58], rotation: [0, 0, 0], scale: [1, 1, 1] }
      },
      buildWindowNode('window_left', -0.44),
      buildWindowNode('window_right', 0.44),
      {
        name: 'porch_step',
        part: { primitive: 'box', size: [0.44, 0.08, 0.22], position: [0, 0.04, 0.68], parent: 'foundation_plinth' },
        geometry: { type: 'box', params: { width: 0.44, height: 0.08, depth: 0.22 } },
        material: { type: 'physical', color: '#94a3b8', roughness: 0.72, metalness: 0.05 },
        transform: { position: [0, 0.04, 0.68], rotation: [0, 0, 0], scale: [1, 1, 1] }
      }
  ]);
}

export function synthesizeTreeSpec(
  name: string,
  palette: SynthesizedPalette,
  polycount: number,
  promptLower: string
): SynthesizedSceneSpec {
  const isAutumn = /\b(autumn|fall|maple|orange|red|gold|golden|sakura|cherry|pink)\b/i.test(promptLower);
  const foliageColor = isAutumn ? palette.primary : '#15803d';
  const crownColor = isAutumn ? palette.accent : '#22c55e';

  return sceneEnvelope(name, 'BotanicalTree', 'organic', polycount, { position: [1.8, 1.5, 2.8], fov: 40, target: [0, 0.95, 0] }, '#bbf7d0', [
      {
        name: 'root_flare',
        part: { primitive: 'cone', size: [0.46, 0.24, 0.46], position: [0, 0.12, 0] },
        geometry: { type: 'cylinder', params: { radiusTop: 0.14, radiusBottom: 0.24, height: 0.24, radialSegments: 24 } },
        material: { type: 'physical', color: '#5c3a21', roughness: 0.85, metalness: 0.02 },
        transform: groundTransform(0.12)
      },
      {
        name: 'tree_trunk',
        part: { primitive: 'cylinder', size: [0.24, 0.92, 0.24], position: [0, 0.62, 0], parent: 'root_flare' },
        geometry: { type: 'cylinder', params: { radiusTop: 0.09, radiusBottom: 0.14, height: 0.92, radialSegments: 24 } },
        material: { type: 'physical', color: '#6b4226', roughness: 0.82, metalness: 0.02 },
        transform: { position: [0, 0.62, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
      },
      {
        name: 'branch_left',
        part: { primitive: 'cylinder', size: [0.09, 0.48, 0.09], position: [-0.2, 0.96, 0.04], parent: 'tree_trunk' },
        geometry: { type: 'cylinder', params: { radiusTop: 0.032, radiusBottom: 0.055, height: 0.48, radialSegments: 16 } },
        material: { type: 'physical', color: '#6b4226', roughness: 0.82, metalness: 0.02 },
        transform: { position: [-0.2, 0.96, 0.04], rotation: [0, 0, 0.62], scale: [1, 1, 1] }
      },
      {
        name: 'branch_right',
        part: { primitive: 'cylinder', size: [0.09, 0.46, 0.09], position: [0.22, 1.02, -0.05], parent: 'tree_trunk' },
        geometry: { type: 'cylinder', params: { radiusTop: 0.03, radiusBottom: 0.052, height: 0.46, radialSegments: 16 } },
        material: { type: 'physical', color: '#6b4226', roughness: 0.82, metalness: 0.02 },
        transform: { position: [0.22, 1.02, -0.05], rotation: [0, 0, -0.58], scale: [1, 1, 1] }
      },
      {
        name: 'canopy_lower',
        part: { primitive: 'sphere', size: [1.05, 0.68, 1.05], position: [0, 1.24, 0], parent: 'tree_trunk' },
        geometry: { type: 'sphere', params: { radius: 0.52, widthSegments: 28, heightSegments: 20 } },
        material: { type: 'physical', color: foliageColor, roughness: 0.72, metalness: 0.02 },
        transform: { position: [0, 1.24, 0], rotation: [0, 0, 0], scale: [1.06, 0.72, 1.02] }
      },
      {
        name: 'canopy_side_left',
        part: { primitive: 'sphere', size: [0.68, 0.52, 0.68], position: [-0.42, 1.18, 0.14], parent: 'branch_left' },
        geometry: { type: 'sphere', params: { radius: 0.34, widthSegments: 24, heightSegments: 18 } },
        material: { type: 'physical', color: foliageColor, roughness: 0.72, metalness: 0.02 },
        transform: { position: [-0.42, 1.18, 0.14], rotation: [0, 0, 0], scale: [1.02, 0.82, 0.98] }
      },
      {
        name: 'canopy_side_right',
        part: { primitive: 'sphere', size: [0.66, 0.52, 0.66], position: [0.4, 1.24, -0.14], parent: 'branch_right' },
        geometry: { type: 'sphere', params: { radius: 0.33, widthSegments: 24, heightSegments: 18 } },
        material: { type: 'physical', color: crownColor, roughness: 0.68, metalness: 0.02 },
        transform: { position: [0.4, 1.24, -0.14], rotation: [0, 0, 0], scale: [1, 0.84, 1] }
      },
      {
        name: 'canopy_crown',
        part: { primitive: 'sphere', size: [0.76, 0.58, 0.76], position: [0, 1.62, 0], parent: 'canopy_lower' },
        geometry: { type: 'sphere', params: { radius: 0.38, widthSegments: 26, heightSegments: 20 } },
        material: { type: 'physical', color: crownColor, roughness: 0.68, metalness: 0.02 },
        transform: { position: [0, 1.62, 0], rotation: [0, 0, 0], scale: [1.02, 0.82, 1] }
      }
  ]);
}

function buildStrapNode(name: string, xPos: number, trimColor: string) {
  return {
    name,
    part: { primitive: 'roundedBox', size: [0.11, 0.96, 0.045], position: [xPos, 0.68, -0.32], parent: 'main_pack_body' },
    geometry: { type: 'roundedBox', params: { width: 0.11, height: 0.96, depth: 0.045, radius: 0.015 } },
    material: { type: 'physical', color: trimColor, roughness: 0.76, metalness: 0.04 },
    transform: { position: [xPos, 0.68, -0.32] as [number, number, number], rotation: [0.06, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] }
  };
}

function buildSidePocketNode(name: string, xPos: number, fabricColor: string, roughness: number, metalness: number) {
  return {
    name,
    part: { primitive: 'roundedBox', size: [0.1, 0.38, 0.24], position: [xPos, 0.34, 0.02], parent: 'main_pack_body' },
    geometry: { type: 'roundedBox', params: { width: 0.1, height: 0.38, depth: 0.24, radius: 0.02 } },
    material: { type: 'physical', color: fabricColor, roughness, metalness },
    transform: { position: [xPos, 0.34, 0.02] as [number, number, number], rotation: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number] }
  };
}

export function synthesizeBackpackSpec(
  name: string,
  palette: SynthesizedPalette,
  polycount: number,
  promptLower: string
): SynthesizedSceneSpec {
  const hasExplicitColor = /\b(red|blue|green|gold|golden|silver|chrome|black|white|purple|orange|pink|yellow|brown|tan|olive)\b/i.test(promptLower);
  const isMetallic = /\b(silver|chrome|gold|golden|metallic)\b/i.test(promptLower);
  const fabricColor = hasExplicitColor ? palette.primary : '#334155';
  const trimColor = isMetallic ? '#475569' : '#1e293b';
  const roughness = isMetallic ? 0.28 : 0.78;
  const metalness = isMetallic ? 0.72 : 0.05;

  return {
    name: name || 'TravelBackpack',
    archetype: 'game-prop',
    target_polycount: polycount || 14000,
    camera: { position: [1.6, 1.15, 2.35], fov: 40, target: [0, 0.68, 0] },
    lights: buildStudioLights(palette.accent),
    nodes: [
      {
        name: 'padded_base',
        part: { primitive: 'roundedBox', size: [0.84, 0.1, 0.48], position: [0, 0.05, 0] },
        geometry: { type: 'roundedBox', params: { width: 0.84, height: 0.1, depth: 0.48, radius: 0.03 } },
        material: { type: 'physical', color: trimColor, roughness: 0.84, metalness: 0.04 },
        transform: { position: [0, 0.05, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
      },
      {
        name: 'main_pack_body',
        part: { primitive: 'roundedBox', size: [0.86, 1.12, 0.46], position: [0, 0.64, 0], parent: 'padded_base' },
        geometry: { type: 'roundedBox', params: { width: 0.86, height: 1.12, depth: 0.46, radius: 0.09 } },
        material: { type: 'physical', color: fabricColor, roughness, metalness, clearcoat: isMetallic ? 0.35 : 0.05 },
        transform: { position: [0, 0.64, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
      },
      {
        name: 'top_flap_crown',
        part: { primitive: 'roundedBox', size: [0.82, 0.18, 0.44], position: [0, 1.24, 0.02], parent: 'main_pack_body' },
        geometry: { type: 'roundedBox', params: { width: 0.82, height: 0.18, depth: 0.44, radius: 0.06 } },
        material: { type: 'physical', color: fabricColor, roughness, metalness },
        transform: { position: [0, 1.24, 0.02], rotation: [0.05, 0, 0], scale: [1, 1, 1] }
      },
      {
        name: 'front_zip_pocket',
        part: { primitive: 'roundedBox', size: [0.68, 0.52, 0.16], position: [0, 0.42, 0.28], parent: 'main_pack_body' },
        geometry: { type: 'roundedBox', params: { width: 0.68, height: 0.52, depth: 0.16, radius: 0.04 } },
        material: { type: 'physical', color: fabricColor, roughness: Math.min(0.9, roughness + 0.04), metalness },
        transform: { position: [0, 0.42, 0.28], rotation: [0, 0, 0], scale: [1, 1, 1] }
      },
      {
        name: 'front_zipper_trim',
        part: { primitive: 'roundedBox', size: [0.64, 0.035, 0.04], position: [0, 0.64, 0.36], parent: 'front_zip_pocket' },
        geometry: { type: 'roundedBox', params: { width: 0.64, height: 0.035, depth: 0.04, radius: 0.008 } },
        material: { type: 'physical', color: '#cbd5e1', roughness: 0.2, metalness: 0.9 },
        transform: { position: [0, 0.64, 0.36], rotation: [0, 0, 0], scale: [1, 1, 1] }
      },
      {
        name: 'top_carry_handle',
        part: { primitive: 'torus', size: [0.24, 0.14, 0.05], position: [0, 1.38, -0.04], parent: 'top_flap_crown' },
        geometry: { type: 'torus', params: { radius: 0.11, tube: 0.022, radialSegments: 14, tubularSegments: 28 } },
        material: { type: 'physical', color: trimColor, roughness: 0.72, metalness: 0.06 },
        transform: { position: [0, 1.38, -0.04], rotation: [0, 0, 0], scale: [1.1, 0.75, 1] }
      },
      buildSidePocketNode('side_pocket_left', -0.46, fabricColor, roughness, metalness),
      buildSidePocketNode('side_pocket_right', 0.46, fabricColor, roughness, metalness),
      buildStrapNode('shoulder_strap_left', -0.24, trimColor),
      buildStrapNode('shoulder_strap_right', 0.24, trimColor)
    ]
  };
}
