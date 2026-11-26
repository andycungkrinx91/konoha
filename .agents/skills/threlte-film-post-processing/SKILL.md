---
name: threlte-film-post-processing
description: Film-grade post-processing and cinematic grading for Threlte v8 and Svelte 5. Selective bloom, chromatic aberration, 35mm film grain, anime LUT color grading, vignette, and beat-synced camera pulse.
version: 1.0.0
author: andycungkrinx91 <andy.silva270114@gmail.com>
category: post-processing
tags: [threlte, svelte5, threejs, yamanaka, jonin, post-processing, bloom, lut, film]
---

# Threlte Film Post-Processing Pipeline

This skill provides cinematic post-processing passes, selective bloom, chromatic aberration, 35mm film grain, anime LUT color grading, and audio-reactive beat synchronization for Threlte v8 and Svelte 5.

## Architecture Alignment

- **Archetype**: `@yamanaka` (Spatial Subsystem Specialist) & `@jonin` (UI & Motion Specialist)
- **Framework Target**: Threlte v8 (`@threlte/core`), Svelte 5 (`^5.59.1`), Three.js (`r174+`), `postprocessing` library
- **Key Capabilities**:
  1. Selective bloom isolating emissive anime energy blades without blurring background meshes.
  2. Film grain and chromatic aberration simulating 35mm optical lens characteristics.
  3. 3D LUT (Look-Up Table) color grading for Makoto Shinkai / Studio Ghibli palettes.
  4. Music beat synchronization pulsing bloom threshold on audio snare/kick hits.

---

## 1. EffectComposer Setup in Svelte 5

Render passes must follow strict pipeline order:
1. `RenderPass` (Base scene)
2. `SelectiveBloomEffect` (Glow isolation)
3. `ChromaticAberrationEffect` (Lens fringing)
4. `NoiseEffect` / Film Grain (Organic texture)
5. `LUT3DEffect` (Color palette grade)
6. `ToneMappingEffect` (Terminal gamut conversion)

### Svelte 5 Component Architecture
```svelte
<script>
  import { useTask, useThrelte } from '@threlte/core';
  import {
    EffectComposer,
    RenderPass,
    EffectPass,
    BloomEffect,
    ChromaticAberrationEffect,
    NoiseEffect,
    BlendFunction
  } from 'postprocessing';
  import * as THREE from 'three';

  const { scene, camera, renderer } = useThrelte();

  let composer;
  let bloomEffect;

  $effect(() => {
    if (!$renderer || !$scene || !$camera) return;

    composer = new EffectComposer($renderer);
    composer.addPass(new RenderPass($scene, $camera));

    bloomEffect = new BloomEffect({
      intensity: 1.5,
      luminanceThreshold: 0.8,
      luminanceSmoothing: 0.2
    });

    const chromaticAberration = new ChromaticAberrationEffect({
      offset: new THREE.Vector2(0.002, 0.002)
    });

    const noise = new NoiseEffect({
      blendFunction: BlendFunction.OVERLAY,
      premultiply: true
    });
    noise.blendMode.opacity.value = 0.08;

    const effectPass = new EffectPass($camera, bloomEffect, chromaticAberration, noise);
    composer.addPass(effectPass);

    return () => {
      composer.dispose();
    };
  });

  useTask((delta) => {
    if (composer) {
      composer.render(delta);
    }
  }, { stage: 'render', autoInvalidate: false });
</script>
```

---

## 2. Anime LUT Color Grading

3D LUT cubes remap raw render colors to stylized anime tones:
- **Warm Golden Hour**: Deepens cyan skies and boosts amber sunset highlights.
- **Cool Cyberpunk Night**: Shifts mid-tones to indigo and contrasts neon magenta.

```javascript
import { LUT3DEffect, LookupTexture3D } from 'postprocessing';

export async function loadAnimeLut(lutUrl) {
  const lutTexture = await LookupTexture3D.fromURL(lutUrl);
  return new LUT3DEffect(lutTexture);
}
```

---

## 3. Audio-Reactive Beat Synchronization

Pulse post-processing parameters on musical transients:
```javascript
export class BeatSyncDirector {
  constructor(bloomEffect) {
    this.bloom = bloomEffect;
    this.baseIntensity = 1.2;
    this.peakIntensity = 3.5;
  }

  onKick() {
    this.bloom.intensity = this.peakIntensity;
  }

  update(delta) {
    // Smoothly decay back to baseline intensity
    this.bloom.intensity = THREE.MathUtils.lerp(
      this.bloom.intensity,
      this.baseIntensity,
      1.0 - Math.exp(-8.0 * delta)
    );
  }
}
```

---

## 4. Pipeline Verification

Run `node scripts/test_postprocess.js` to validate pass order sequence and shader stage dependencies.
