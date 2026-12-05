<script lang="ts">
  import { T, useThrelte } from '@threlte/core';
  import * as THREE from 'three';
  import { STUDIO_LIGHT_PRESETS, type StudioLightPreset } from './animeStudioShaders.ts';

  let {
    lightPreset = STUDIO_LIGHT_PRESETS.studio as StudioLightPreset,
    fogDensity = 0.026
  }: {
    lightPreset?: StudioLightPreset;
    fogDensity?: number;
  } = $props();

  const { scene } = useThrelte();
  const bgColor = new THREE.Color(STUDIO_LIGHT_PRESETS.studio.bg);

  export function applyLighting(preset: StudioLightPreset): void {
    if (!scene) return;
    bgColor.setHex(preset.bg);
    scene.background = bgColor;
    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.setHex(preset.bg);
      scene.fog.density = fogDensity;
    } else {
      scene.fog = new THREE.FogExp2(preset.bg, fogDensity);
    }
  }

  $effect(() => {
    applyLighting(lightPreset);
  });
</script>

<T.AmbientLight color={lightPreset.ambient[0]} intensity={lightPreset.ambient[1]} />
<T.HemisphereLight args={lightPreset.hemi} />
<T.DirectionalLight
  color={lightPreset.key[0]}
  intensity={lightPreset.key[1]}
  position={lightPreset.key[2]}
  castShadow
/>
<T.DirectionalLight
  color={lightPreset.fill[0]}
  intensity={lightPreset.fill[1]}
  position={lightPreset.fill[2]}
/>
<T.DirectionalLight
  color={lightPreset.rim[0]}
  intensity={lightPreset.rim[1]}
  position={lightPreset.rim[2]}
/>
