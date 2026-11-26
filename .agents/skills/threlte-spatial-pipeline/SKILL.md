---
name: threlte-spatial-pipeline
description: Spatial 3D asset pipeline for Threlte v8 and Svelte 5. GLTF/GLB optimization, watertight procedural geometry verification, bounding-box auto-framing, and GPU memory disposal.
version: 1.0.0
author: andycungkrinx91 <andy.silva270114@gmail.com>
category: 3d-graphics
tags: [threlte, svelte5, threejs, yamanaka, gltf, glb, memory-management]
---

# Threlte Spatial Pipeline Standard Operating Procedure

This skill provides production-grade asset optimization, procedural geometry inspection, dynamic camera auto-framing, and rigorous GPU memory lifecycle management for 3D web applications built with Threlte v8 and Svelte 5.

## Architecture Alignment

- **Archetype**: `@yamanaka` (Generative 3D & Spatial Subsystem Specialist)
- **Framework Target**: Threlte v8 (`@threlte/core`, `@threlte/extras`), Svelte 5 (`^5.59.1`), Three.js (`r174+`)
- **Core Principles**:
  1. Zero GPU memory leakage via recursive resource disposal on unmount.
  2. Sub-50ms scene loading via DRACO geometry compression and KTX2 texture transcoding.
  3. Automatic object framing regardless of origin pivot offset or raw imported scale.
  4. Manifold watertightness verification on procedurally synthesized meshes.

---

## 1. Asset Optimization Pipeline

Raw 3D exports from Blender or CAD software contain unindexed buffers, redundant duplicate vertices, and uncompressed 4K PNG/JPEG textures. Assets must pass through the `@gltf-transform/cli` pipeline before web deployment.

### Automated Transform Routine
```bash
# Clean, weld redundant vertices, simplify, compress geometry with Draco, and transcode textures to KTX2
gltf-transform optimize input.glb output.glb \
  --draco.method edgebreaker \
  --draco.quantize-position-bits 14 \
  --draco.quantize-normal-bits 10 \
  --texture-compress ktx2
```

Refer to [gltf_optimization.md](references/gltf_optimization.md) for parameter benchmarks and byte reduction metrics.

---

## 2. Bounding Box Auto-Framing

Imported models frequently have irregular pivot centers and arbitrary dimensions. Compute an oriented bounding box and auto-reposition the camera to frame the object completely within the frustum.

### Svelte 5 Component Pattern
```svelte
<script>
  import { T, useThrelte } from '@threlte/core';
  import { useGltf } from '@threlte/extras';
  import * as THREE from 'three';

  let { url, padding = 1.25 } = $props();
  const { camera } = useThrelte();
  const gltf = useGltf(url);

  $effect(() => {
    if (!$gltf?.scene || !$camera) return;

    const box = new THREE.Box3().setFromObject($gltf.scene);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    // Reposition object to center pivot at world origin
    $gltf.scene.position.sub(center);

    // Calculate required distance based on camera vertical field of view
    const maxDim = Math.max(size.x, size.y, size.z);
    const fov = $camera.fov * (Math.PI / 180);
    let cameraZ = (maxDim / 2) / Math.tan(fov / 2);
    cameraZ *= padding;

    $camera.position.set(0, size.y * 0.2, cameraZ);
    $camera.lookAt(0, 0, 0);
    $camera.updateProjectionMatrix();
  });
</script>

{#if $gltf}
  <T is={$gltf.scene} />
{/if}
```

---

## 3. Watertight Geometry Inspection

For procedurally generated models (Yamanaka Manifold pipeline), verify topological validity before rendering:
- Every edge must connect exactly two faces (2-manifold).
- No non-manifold vertices, degenerate zero-area triangles, or NaN coordinates.

Use `scripts/inspect_glb.js` to inspect binary structure, chunks, and buffer alignments.

---

## 4. Complete GPU Memory Disposal

Svelte components mount and unmount dynamically during user navigation. Three.js textures, buffer geometries, and render targets allocate native GPU memory that JavaScript garbage collection cannot free automatically.

### Recursive Traversal Disposal Function
```javascript
export function disposeHierarchy(root) {
  if (!root) return;

  root.traverse((node) => {
    if (!node.isMesh) return;

    if (node.geometry) {
      node.geometry.dispose();
    }

    if (node.material) {
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      for (const mat of materials) {
        // Dispose all assigned texture maps
        for (const key of Object.keys(mat)) {
          const value = mat[key];
          if (value && typeof value === 'object' && 'minFilter' in value) {
            value.dispose();
          }
        }
        mat.dispose();
      }
    }
  });
}
```

In Threlte Svelte 5 components, register this cleanup in `onDestroy` or `$effect` return handlers:
```svelte
<script>
  import { onDestroy } from 'svelte';
  import { disposeHierarchy } from './cleanup.js';

  let modelGroup;

  onDestroy(() => {
    disposeHierarchy(modelGroup);
  });
</script>
```
