---
name: threlte-anime-vfx-particles
description: High-performance GPU particle systems and anime visual effects in Threlte v8 and Svelte 5. InstancedMesh speed lines, chakra energy auras, radial impact shockwaves, and inverted-frame flashes.
version: 1.0.0
author: andycungkrinx91 <andy.silva270114@gmail.com>
category: vfx
tags: [threlte, svelte5, threejs, jonin, yamanaka, particles, vfx, anime]
---

# Threlte Anime VFX & GPU Particle Pipeline

This skill provides production patterns for high-density GPU particle systems, anime speed lines, chakra aura energy fields, expanding shockwaves, and high-impact action flashes in Threlte v8 and Svelte 5.

## Architecture Alignment

- **Archetype**: `@jonin` (UI & Motion Specialist) & `@yamanaka` (Generative 3D Specialist)
- **Framework Target**: Threlte v8 (`@threlte/core`), Svelte 5 (`^5.59.1`), Three.js (`r174+`)
- **Key Capabilities**:
  1. 10,000+ particles at 60 FPS using single-draw-call `THREE.InstancedMesh`.
  2. Manga / anime dynamic speed lines with radial perspective convergence.
  3. Swirling chakra aura emitters with noise-perturbed upward velocity.
  4. 1-frame inverted monochrome impact flashes for strike frames.

---

## 1. High-Density InstancedMesh Emitter

Avoid creating individual `Mesh` objects. Use `T.InstancedMesh` with a persistent matrix buffer.

### Svelte 5 Implementation Pattern
```svelte
<script>
  import { T, useTask } from '@threlte/core';
  import * as THREE from 'three';

  let { count = 3000, color = '#38bdf8' } = $props();
  let instancedMesh;

  const dummy = new THREE.Object3D();
  const particles = Array.from({ length: count }, () => ({
    x: (Math.random() - 0.5) * 10,
    y: Math.random() * 8,
    z: (Math.random() - 0.5) * 10,
    vx: (Math.random() - 0.5) * 0.05,
    vy: 0.05 + Math.random() * 0.08,
    vz: (Math.random() - 0.5) * 0.05,
    scale: 0.05 + Math.random() * 0.1,
    life: Math.random()
  }));

  useTask((delta) => {
    if (!instancedMesh) return;

    for (let i = 0; i < count; i++) {
      const p = particles[i];
      p.y += p.vy;
      p.x += p.vx;
      p.z += p.vz;
      p.life += delta * 0.5;

      if (p.y > 8.0 || p.life > 1.0) {
        p.y = 0;
        p.x = (Math.random() - 0.5) * 8;
        p.z = (Math.random() - 0.5) * 8;
        p.life = 0;
      }

      dummy.position.set(p.x, p.y, p.z);
      const s = p.scale * (1.0 - p.life);
      dummy.scale.set(s, s * 2.5, s);
      dummy.updateMatrix();

      instancedMesh.setMatrixAt(i, dummy.matrix);
    }
    instancedMesh.instanceMatrix.needsUpdate = true;
  });
</script>

<T.InstancedMesh
  bind:ref={instancedMesh}
  args={[undefined, undefined, count]}
>
  <T.CylinderGeometry args={[0.02, 0.08, 0.4, 4]} />
  <T.MeshBasicMaterial {color} transparent opacity={0.85} blending={THREE.AdditiveBlending} />
</T.InstancedMesh>
```

---

## 2. Anime Speed Lines

Speed lines converge toward an optical vanishing point or zoom center.

```javascript
export function generateSpeedLineGeometry(count = 200, radius = 5.0, depth = 15.0) {
  const positions = new Float32Array(count * 2 * 3);
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const r = radius + (Math.random() - 0.5) * 2.0;
    const x = Math.cos(angle) * r;
    const y = Math.sin(angle) * r;

    // Line start (distant)
    positions[i * 6 + 0] = x * 1.5;
    positions[i * 6 + 1] = y * 1.5;
    positions[i * 6 + 2] = -depth;

    // Line end (closer to camera)
    positions[i * 6 + 3] = x;
    positions[i * 6 + 4] = y;
    positions[i * 6 + 5] = depth * 0.2;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  return geometry;
}
```

---

## 3. Impact Flash (Single Frame Inversion)

Classic anime fights feature a single-frame monochrome negative flash on impact:
```svelte
<script>
  let { active = false, durationMs = 33 } = $props(); // ~2 frames at 60fps
</script>

{#if active}
  <div
    class="pointer-events-none fixed inset-0 z-50 bg-white mix-blend-difference"
    style="animation: flashFade {durationMs}ms steps(2) forwards;"
  ></div>
{/if}
```

---

## 4. Verification

Run `node scripts/benchmark_particles.ts` to ensure particle transformation update loops sustain 60 FPS under a 5,000 instance load without garbage collection stutter.
