---
name: threlte-anime-2d-motion
description: Production-grade 2D anime sprite rigging, multi-plane depth parallax, 60fps kinematics, dual-plane opacity cross-fading, and squash-and-stretch deformations in Svelte 5 + Threlte v8.
tags:
  - threlte
  - svelte5
  - 2d-animation
  - sprite-rigging
  - kinematics
  - parallax
  - squash-stretch
  - jonin
---

# Threlte Anime 2D Motion Engineering

Standard Operating Procedure for implementing deterministic, 60fps 2D anime animation pipelines using Svelte 5 runes (`$state`, `$derived`, `$effect`) and Threlte v8.

## Operational Triggers
- **Invoke when**: Building 2D anime side-scrolling or multi-plane parallax scenes, rigging sprite sheets, implementing character state machines (idle, run, jump, fall, dash), eliminating texture-swap frame drops via dual-plane cross-fading, or adding physical squash-and-stretch on impact.
- **Tailored for**: `@jonin` (UI & Motion Specialist) and anime film scene compositors.

## Core Architectural Invariants
1. **Svelte 5 Runes Only**: Use `$state` for frame indexes and kinematic state, `$derived` for matrix transforms and UV calculations, and `$effect` for state transitions. Do not use legacy Svelte 4 `let` reactivity or `$:`.
2. **Threlte v8 Task Loop**: Use `useTask((delta) => { ... })` instead of deprecated `useFrame`. Never execute state updates in raw `requestAnimationFrame` or `setInterval`.
3. **Volume-Preserving Scale**: Enforce $S_x \times S_y = 1.0$ during squash-and-stretch deformations to prevent unnatural sprite distortion.
4. **Dual-Plane Buffering**: Alternate between two pre-warmed textured quad planes (`PlaneA` and `PlaneB`) with opacity cross-fading to prevent WebGL pipeline stalls on texture re-binds.
5. **Fixed Multi-Plane Parallax Depths**:
   - Sky Plane: $Z = -100$, scroll factor $0.05$
   - Background Mountain/City: $Z = -50$, scroll factor $0.20$
   - Midground Gameplay/Action Plane: $Z = 0$, scroll factor $1.00$
   - Foreground Reeds/Foliage: $Z = 15$, scroll factor $1.40$

## Implementation Contract

### 1. Dual-Plane Sprite Rigging (`SpriteRig.svelte`)
```svelte
<script lang="ts">
  import { T, useTask } from '@threlte/core';
  import * as THREE from 'three';

  interface Props {
    textureUrl: string;
    cols: number;
    rows: number;
    fps?: number;
    animationState: 'idle' | 'run' | 'jump' | 'dash';
  }

  let { textureUrl, cols, rows, fps = 12, animationState }: Props = $props();

  let activePlane = $state<0 | 1>(0);
  let frameIndex = $state(0);
  let opacityA = $state(1);
  let opacityB = $state(0);
  let elapsed = $state(0);

  // Pre-warmed shared textures and geometry
  const texture = new THREE.TextureLoader().load(textureUrl);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;

  // Frame UV calculation
  let uScale = $derived(1 / cols);
  let vScale = $derived(1 / rows);

  useTask((delta) => {
    elapsed += delta;
    const interval = 1 / fps;
    if (elapsed >= interval) {
      elapsed -= interval;
      frameIndex = (frameIndex + 1) % (cols * rows);
      // Dual-plane cross-fade swap
      activePlane = activePlane === 0 ? 1 : 0;
      opacityA = activePlane === 0 ? 1 : 0;
      opacityB = activePlane === 1 ? 1 : 0;
    }
  });
</script>

<T.Group>
  <!-- Plane A -->
  <T.Mesh position={[0, 0, 0]}>
    <T.PlaneGeometry args={[1, 1]} />
    <T.MeshBasicMaterial
      map={texture}
      transparent
      opacity={opacityA}
      depthWrite={false}
    />
  </T.Mesh>

  <!-- Plane B -->
  <T.Mesh position={[0, 0, 0.001]}>
    <T.PlaneGeometry args={[1, 1]} />
    <T.MeshBasicMaterial
      map={texture}
      transparent
      opacity={opacityB}
      depthWrite={false}
    />
  </T.Mesh>
</T.Group>
```

### 2. 60fps Kinematics Controller (`KinematicRig.svelte`)
```svelte
<script lang="ts">
  import { T, useTask } from '@threlte/core';

  interface KinematicState {
    x: number;
    y: number;
    vx: number;
    vy: number;
    scaleX: number;
    scaleY: number;
    grounded: boolean;
  }

  const GRAVITY = -24.0;
  const JUMP_IMPULSE = 14.0;
  const RUN_SPEED = 8.0;

  let state = $state<KinematicState>({
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    scaleX: 1,
    scaleY: 1,
    grounded: true
  });

  export function triggerJump() {
    if (state.grounded) {
      state.vy = JUMP_IMPULSE;
      state.grounded = false;
      // Takeoff stretch
      state.scaleX = 0.8;
      state.scaleY = 1.25;
    }
  }

  useTask((delta) => {
    if (!state.grounded) {
      state.vy += GRAVITY * delta;
      state.y += state.vy * delta;

      if (state.y <= 0) {
        state.y = 0;
        state.vy = 0;
        state.grounded = true;
        // Impact squash
        state.scaleX = 1.3;
        state.scaleY = 0.77;
      }
    }

    // Spring relaxation back to 1.0
    state.scaleX += (1.0 - state.scaleX) * Math.min(delta * 12, 1);
    state.scaleY += (1.0 - state.scaleY) * Math.min(delta * 12, 1);
  });
</script>

<T.Group position={[state.x, state.y, 0]} scale={[state.scaleX, state.scaleY, 1]}>
  <slot />
</T.Group>
```

## Common Pitfalls
- **Texture bleed**: Set `texture.generateMipmaps = false` and `texture.minFilter = THREE.NearestFilter` for clean pixel/cel anime edges.
- **Sorting glitches**: Set `depthWrite = false` on all transparent parallax planes and sort explicitly with `renderOrder`.
- **Garbage collection spikes**: Pre-allocate `Vector3` and `Matrix4` objects outside `useTask`.
