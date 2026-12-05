# GLTF & GLB Optimization Pipeline Reference

This guide outlines optimization standards for 3D assets targeted for Threlte v8 and Three.js r174+.

## 1. Pipeline Stages

Production web 3D models must adhere to the 4-phase transformation:

```
[Blender / CAD Export] 
        │
        ▼
   1. Deduplication & Pruning (Remove unreferenced nodes, materials, animations)
        │
        ▼
   2. Mesh Processing (Weld redundant vertices, re-index draw calls)
        │
        ▼
   3. Geometry Compression (Google Draco or Meshopt quantization)
        │
        ▼
   4. Texture Transcoding (Basis Universal / KTX2 GPU textures)
```

---

## 2. gltf-transform CLI Commands

### Dedicated Optimization Script
```bash
# Step A: Clean and deduplicate
gltf-transform dedup model_raw.glb model_clean.glb
gltf-transform prune model_clean.glb model_clean.glb

# Step B: Weld vertices with 0.0001 distance tolerance
gltf-transform weld model_clean.glb model_welded.glb --tolerance 0.0001

# Step C: Quantize geometry with Draco
gltf-transform draco model_welded.glb model_draco.glb \
  --quantize-position-bits 14 \
  --quantize-normal-bits 10 \
  --quantize-texcoord-bits 12 \
  --quantize-color-bits 8

# Step D: Transcode textures to KTX2 UASTC with Zstandard supercompression
gltf-transform uastc model_draco.glb model_final.glb --level 2 --zstd 18
```

---

## 3. Threlte / Three.js Loader Configuration

In Threlte v8, configure DRACOLoader and KTX2Loader with workers to avoid main thread jank:

```javascript
import * as THREE from 'three';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export function createConfiguredLoader(renderer) {
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');

  const ktx2Loader = new KTX2Loader();
  ktx2Loader.setTranscoderPath('https://cdn.jsdelivr.net/npm/three@0.174.0/examples/jsm/libs/basis/');
  ktx2Loader.detectSupport(renderer);

  const gltfLoader = new GLTFLoader();
  gltfLoader.setDRACOLoader(dracoLoader);
  gltfLoader.setKTX2Loader(ktx2Loader);

  return gltfLoader;
}
```

---

## 4. Size & Performance Targets

| Metric | Target | Hard Maximum |
| :--- | :--- | :--- |
| **Total GLB File Size** | < 3.5 MB | 8.0 MB |
| **Triangle Count (Hero Object)** | 25,000 - 60,000 | 120,000 |
| **Triangle Count (Prop / Env)** | 2,000 - 10,000 | 25,000 |
| **Draw Calls per Scene** | < 30 | 60 |
| **Texture Dimensions** | 1024x1024 (Hero 2048x2048) | 2048x2048 |
| **GPU Texture VRAM** | < 24 MB | 64 MB |
