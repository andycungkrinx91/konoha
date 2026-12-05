---
name: threlte-cel-shading-shaders
description: Custom GLSL anime cel-shading, inverted-hull ink outlines, stepped lighting ramps, and dynamic studio lighting presets in Svelte 5 + Threlte v8.
tags:
  - threlte
  - svelte5
  - cel-shading
  - toon-shader
  - inverted-hull
  - glsl
  - yamanaka
  - jonin
---

# Threlte Anime Cel-Shading & Outlines

Standard Operating Procedure for authoring custom GLSL cel-shading materials, inverted-hull ink outlines, stepped light quantization, and cinematic anime lighting presets in Svelte 5 and Threlte v8.

## Operational Triggers
- **Invoke when**: Converting PBR models or procedural geometries into traditional 2D hand-drawn anime aesthetic, generating ink contours around 3D characters/props, applying stepped lighting bands, or switching anime lighting atmospheres.
- **Tailored for**: `@yamanaka` (3D Asset Pipeline) and `@jonin` (UI & Visual Staging).

## Core Architectural Invariants
1. **Two-Pass Mesh Architecture**:
   - Pass 1 (Base Toon Body): Front-facing mesh with quantized diffuse bands and specular glint.
   - Pass 2 (Inverted Hull Outline): Back-facing mesh (`side={THREE.BackSide}`) extruded along vertex normals in world space.
2. **Stepped Light Quantization**: Light response must be quantized into distinct cel bands (2-band, 3-band, or 4-band) using smoothstep transitions to avoid harsh aliasing artifacts while preserving the anime cell look.
3. **Screen-Space Scaled Outlines**: Outline extrusion must scale with distance from camera:
   $$\Delta \text{pos} = \mathbf{n} \cdot \text{thickness} \cdot \text{clamp}(\text{dist} \cdot 0.1, 0.5, 2.0)$$
   This prevents outlines from vanishing at distance or engulfing the mesh when close.
4. **Dynamic Preset Uniforms**: Lighting rigs must support instantaneous switching between verified presets (`StudioClean`, `SunsetWarm`, `CyberpunkNeon`) via uniform interpolation.

## Implementation Contract

### 1. Inverted-Hull Anime Mesh (`CelShadedModel.svelte`)
```svelte
<script lang="ts">
  import { T, useTask } from '@threlte/core';
  import * as THREE from 'three';

  interface Props {
    geometry: THREE.BufferGeometry;
    baseColor?: string;
    outlineColor?: string;
    outlineThickness?: number;
    preset?: 'studio' | 'sunset' | 'cyberpunk';
  }

  let {
    geometry,
    baseColor = '#ffeedd',
    outlineColor = '#1a1020',
    outlineThickness = 0.025,
    preset = 'studio'
  }: Props = $props();

  // Uniform state
  const lightDirection = new THREE.Vector3(0.5, 1.0, 0.75).normalize();
  const uniforms = {
    uBaseColor: { value: new THREE.Color(baseColor) },
    uOutlineColor: { value: new THREE.Color(outlineColor) },
    uOutlineThickness: { value: outlineThickness },
    uLightDirection: { value: lightDirection },
    uBands: { value: 3.0 }
  };

  $effect(() => {
    uniforms.uBaseColor.value.set(baseColor);
    uniforms.uOutlineColor.value.set(outlineColor);
    uniforms.uOutlineThickness.value = outlineThickness;
  });

  const vertexShaderToon = `
    varying vec3 vNormal;
    varying vec3 vViewPosition;

    void main() {
      vNormal = normalize(normalMatrix * normal);
      vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
      vViewPosition = -mvPosition.xyz;
      gl_Position = projectionMatrix * mvPosition;
    }
  `;

  const fragmentShaderToon = `
    uniform vec3 uBaseColor;
    uniform vec3 uLightDirection;
    uniform float uBands;
    varying vec3 vNormal;
    varying vec3 vViewPosition;

    void main() {
      vec3 normal = normalize(vNormal);
      vec3 lightDir = normalize(uLightDirection);
      float nDotL = max(0.0, dot(normal, lightDir));

      // Stepped light quantization
      float stepped = floor(nDotL * uBands) / uBands;
      float intensity = smoothstep(0.0, 0.05, stepped);

      vec3 shadowColor = uBaseColor * 0.45;
      vec3 finalColor = mix(shadowColor, uBaseColor, intensity);

      gl_FragColor = vec4(finalColor, 1.0);
    }
  `;

  const vertexShaderOutline = `
    uniform float uOutlineThickness;

    void main() {
      vec3 extruded = position + normal * uOutlineThickness;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(extruded, 1.0);
    }
  `;

  const fragmentShaderOutline = `
    uniform vec3 uOutlineColor;

    void main() {
      gl_FragColor = vec4(uOutlineColor, 1.0);
    }
  `;
</script>

<T.Group>
  <!-- Base Toon Pass -->
  <T.Mesh {geometry}>
    <T.ShaderMaterial
      vertexShader={vertexShaderToon}
      fragmentShader={fragmentShaderToon}
      {uniforms}
    />
  </T.Mesh>

  <!-- Inverted Hull Outline Pass -->
  <T.Mesh {geometry}>
    <T.ShaderMaterial
      vertexShader={vertexShaderOutline}
      fragmentShader={fragmentShaderOutline}
      {uniforms}
      side={THREE.BackSide}
      depthWrite={false}
    />
  </T.Mesh>
</T.Group>
```

## Common Pitfalls
- **Z-Fighting on outlines**: Ensure outline pass uses `side={THREE.BackSide}` and does not write to depth buffer (`depthWrite={false}`) or add a polygon offset (`polygonOffset={true}`, `polygonOffsetFactor={1}`).
- **Hard normal crease tearing**: On hard-surface models, sharp edges will split the outline. Compute smooth vertex normals or use an averaged normal vertex attribute for outline extrusion.
