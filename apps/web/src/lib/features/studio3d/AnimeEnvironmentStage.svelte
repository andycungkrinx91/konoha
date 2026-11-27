<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T } from '@threlte/core';
  import * as THREE from 'three';
  import {
    STUDIO_LIGHT_PRESETS,
    applyAnimeShadingMode,
    createAnimeToonGradient,
    createInvertedHullOutlineMaterial,
    type StudioLightPreset
  } from './animeStudioShaders.ts';
  import {
    disposeObjectTree,
    type BackdropPlateSpec
  } from './threlteEpisodeDirector.ts';

  let {
    lightPreset = STUDIO_LIGHT_PRESETS['anime-cel'] as StudioLightPreset,
    cameraDistance = 6,
    skyboxUrl = undefined as string | undefined,
    backdropPlates = undefined as BackdropPlateSpec[] | undefined,
    cameraX = 0,
    cameraY = 0
  }: {
    lightPreset?: StudioLightPreset;
    cameraDistance?: number;
    skyboxUrl?: string;
    backdropPlates?: BackdropPlateSpec[];
    cameraX?: number;
    cameraY?: number;
  } = $props();

  const toonGradient = createAnimeToonGradient(4);
  const outlineMaterial = createInvertedHullOutlineMaterial(STUDIO_LIGHT_PRESETS['anime-cel'].outlineHex, 0.024);
  outlineMaterial.depthWrite = false;
  outlineMaterial.polygonOffset = true;
  outlineMaterial.polygonOffsetFactor = 1;
  outlineMaterial.polygonOffsetUnits = 1;
  const sharedSingletons = new Set<unknown>([toonGradient, outlineMaterial]);

  const textureLoader = new THREE.TextureLoader();
  const loadedTextures = new Map<string, THREE.Texture>();

  let textureRevision = $state(0);
  let rootGroup = $state<THREE.Group | undefined>(undefined);
  let propGroup = $state<THREE.Group | undefined>(undefined);

  function getOrLoadTexture(url: string | undefined, equirectangular = false): THREE.Texture | null {
    if (!url) return null;
    const hit = loadedTextures.get(url);
    if (hit) return hit;
    const tex = textureLoader.load(url, (loaded) => {
      loaded.colorSpace = THREE.SRGBColorSpace;
      loaded.needsUpdate = true;
      textureRevision += 1;
    });
    tex.colorSpace = THREE.SRGBColorSpace;
    if (equirectangular) {
      tex.mapping = THREE.EquirectangularReflectionMapping;
    } else {
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
    }
    loadedTextures.set(url, tex);
    return tex;
  }

  const skyTex = $derived.by(() => {
    void textureRevision;
    return getOrLoadTexture(skyboxUrl, true);
  });

  const resolvedPlates = $derived.by(() => {
    void textureRevision;
    if (!Array.isArray(backdropPlates) || backdropPlates.length === 0) return [];
    return backdropPlates.map((plate) => ({
      plate,
      tex: getOrLoadTexture(plate.url, false),
      offsetX: (plate.x ?? 0) + cameraX * plate.parallaxFactor,
      offsetY: (plate.y ?? 1.2) + cameraY * plate.parallaxFactor
    }));
  });

  export function syncOutlineStyle(preset: StudioLightPreset, camDist: number): void {
    outlineMaterial.uniforms.uColor.value.setHex(preset.outlineHex);
    const safeDist = Number.isFinite(camDist) && camDist > 0 ? camDist : 6;
    outlineMaterial.uniforms.uThickness.value = 0.022 * Math.max(0.5, Math.min(2.0, safeDist * 0.1));
  }

  $effect(() => {
    if (propGroup) {
      applyAnimeShadingMode(propGroup, {
        celShading: true,
        inkOutline: true,
        wireframe: false,
        gradientMap: toonGradient,
        outlineMaterial
      });
    }
  });

  $effect(() => {
    syncOutlineStyle(lightPreset, cameraDistance);
  });

  onDestroy(() => {
    const skip = new Set<unknown>([...sharedSingletons, ...loadedTextures.values()]);
    disposeObjectTree(rootGroup, skip);
    for (const tex of loadedTextures.values()) {
      tex.dispose();
    }
    loadedTextures.clear();
    toonGradient.dispose();
    outlineMaterial.dispose();
  });
</script>

<T.Group bind:ref={rootGroup}>
  <!-- Tier 1: Equirectangular Skybox Sphere or Procedural Horizon Plane -->
  {#if skyTex}
    <T.Mesh scale={[-1, 1, 1]}>
      <T.SphereGeometry args={[450, 32, 32]} />
      <T.MeshBasicMaterial map={skyTex} side={THREE.BackSide} depthWrite={false} fog={false} />
    </T.Mesh>
  {:else}
    <T.Mesh position={[0, 14, -140]}>
      <T.PlaneGeometry args={[280, 140]} />
      <T.MeshBasicMaterial color={lightPreset.bg} depthWrite={false} fog={false} />
    </T.Mesh>
  {/if}

  <!-- Tier 2: Parallax Backdrop Plates or Procedural Distant Silhouettes -->
  {#if resolvedPlates.length > 0}
    <T.Group>
      {#each resolvedPlates as item (item.plate.id)}
        {#if item.tex}
          <T.Mesh position={[item.offsetX, item.offsetY, item.plate.z]}>
            <T.PlaneGeometry args={[item.plate.width, item.plate.height]} />
            <T.MeshBasicMaterial
              map={item.tex}
              transparent
              opacity={item.plate.opacity ?? 1}
              depthWrite={false}
            />
          </T.Mesh>
        {/if}
      {/each}
    </T.Group>
  {:else}
    <T.Group position={[0, 0, -28]}>
      {#each [-11, -5.5, 0, 5.5, 11] as pillarX, idx (pillarX)}
        <T.Mesh position={[pillarX, 2.2 + (idx % 2) * 1.1, -(idx % 3) * 4]}>
          <T.BoxGeometry args={[2.2, 5.4 + (idx % 2) * 2.1, 1.6]} />
          <T.MeshStandardMaterial color={lightPreset.gridSecondary} roughness={0.85} />
        </T.Mesh>
      {/each}
    </T.Group>
  {/if}

  <!-- Tier 3: Cel-Shaded 3D Stage Props (Z = [-2, 2]) -->
  <T.Group bind:ref={propGroup}>
    <T.Mesh position={[0, -0.62, 0]} receiveShadow>
      <T.CylinderGeometry args={[4.4, 4.9, 0.24, 32]} />
      <T.MeshStandardMaterial color={lightPreset.gridSecondary} roughness={0.75} />
    </T.Mesh>
    <T.Mesh position={[-2.6, 0.02, -0.9]} castShadow receiveShadow>
      <T.BoxGeometry args={[1.15, 0.72, 0.52]} />
      <T.MeshStandardMaterial color={0x78350f} roughness={0.65} />
    </T.Mesh>
    <T.Mesh position={[2.6, 0.02, -0.9]} castShadow receiveShadow>
      <T.BoxGeometry args={[1.15, 0.72, 0.52]} />
      <T.MeshStandardMaterial color={0x78350f} roughness={0.65} />
    </T.Mesh>
    <T.Mesh position={[0, -0.22, -1.4]} castShadow receiveShadow>
      <T.BoxGeometry args={[2.2, 0.56, 0.78]} />
      <T.MeshStandardMaterial color={0x475569} roughness={0.6} />
    </T.Mesh>
  </T.Group>

  <!-- Tier 4: Foreground Occlusion Framing (Z = 6.2, renderOrder = 100) -->
  <T.Group position={[0, 0, 6.2]}>
    <T.Mesh position={[-5.2, 0.2, 0.5]} renderOrder={100}>
      <T.PlaneGeometry args={[1.6, 6.5]} />
      <T.MeshBasicMaterial color={0x05070d} transparent opacity={0.68} alphaTest={0.02} depthWrite={false} />
    </T.Mesh>
    <T.Mesh position={[5.2, 0.2, 0.5]} renderOrder={100}>
      <T.PlaneGeometry args={[1.6, 6.5]} />
      <T.MeshBasicMaterial color={0x05070d} transparent opacity={0.68} alphaTest={0.02} depthWrite={false} />
    </T.Mesh>
  </T.Group>
</T.Group>
