<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T, useTask } from '@threlte/core';
  import * as THREE from 'three';
  import { getNinjaAnimeFrames, type AnimeMotionMode, type NinjaProfile } from './ninjaRoster.ts';

  let {
    ninja,
    mode = 'idle' as AnimeMotionMode,
    pointerX = 0,
    pointerY = 0,
    reducedMotion = false,
    accentHex = '#38bdf8'
  }: {
    ninja: NinjaProfile;
    mode?: AnimeMotionMode;
    pointerX?: number;
    pointerY?: number;
    reducedMotion?: boolean;
    accentHex?: string;
  } = $props();

  const loader = new THREE.TextureLoader();
  const textureCache = new Map<string, { tex: THREE.Texture; aspect: number }>();

  let activeTex = $state<THREE.Texture | null>(null);
  let activeAspect = $state(0.75);
  let vfxTex = $state<THREE.Texture | null>(null);
  let depthBgTex = $state<THREE.Texture | null>(null);
  let depthMidTex = $state<THREE.Texture | null>(null);
  let depthFgTex = $state<THREE.Texture | null>(null);

  // Live 2D anime rig transforms updated inside Threlte useTask
  let rigPosX = $state(0);
  let rigPosY = $state(0);
  let rigRotZ = $state(0);
  let rigScaleX = $state(1);
  let rigScaleY = $state(1);

  let vfxRotZ = $state(0);
  let vfxScale = $state(1.9);
  let vfxOpacity = $state(0.45);

  let shadowScaleX = $state(1);
  let shadowOpacity = $state(0.32);

  let sparkGroupRotY = $state(0);
  let sparkGroupPosY = $state(0);

  let elapsed = 0;
  let frameTimer = 0;
  let frameIndex = $state(0);

  const frameUrls = $derived(getNinjaAnimeFrames(ninja, mode));
  const useDepthRig = $derived(mode === 'idle' && Boolean(ninja.depthLayers && depthBgTex && depthMidTex && depthFgTex));

  // Orbiting 2D chakra spark cloud
  const SPARK_COUNT = 26;
  const sparkPositions = new Float32Array(SPARK_COUNT * 3);
  for (let i = 0; i < SPARK_COUNT; i++) {
    const angle = (i / SPARK_COUNT) * Math.PI * 2;
    const radius = 0.72 + (i % 5) * 0.14;
    sparkPositions[i * 3] = Math.cos(angle) * radius;
    sparkPositions[i * 3 + 1] = -0.75 + ((i * 0.37) % 1.65);
    sparkPositions[i * 3 + 2] = -0.15 + Math.sin(angle) * 0.35;
  }
  const sparkGeometry = new THREE.BufferGeometry();
  sparkGeometry.setAttribute('position', new THREE.BufferAttribute(sparkPositions, 3));

  function loadCachedTexture(url: string, onReady: (tex: THREE.Texture, aspect: number) => void) {
    if (!url) return;
    const hit = textureCache.get(url);
    if (hit) {
      onReady(hit.tex, hit.aspect);
      return;
    }
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        const img = tex.image as { width?: number; height?: number } | undefined;
        const aspect = img && img.width && img.height ? img.width / img.height : 0.75;
        textureCache.set(url, { tex, aspect });
        onReady(tex, aspect);
      },
      undefined,
      (err) => {
        console.warn(`[ThrelteNinja2DScene] Texture load failed for ${url}:`, err);
      }
    );
  }

  // Preload all frames for current ninja & mode + VFX + optional depth layers
  $effect(() => {
    const urls = frameUrls;
    frameIndex = 0;
    frameTimer = 0;
    urls.forEach((url, idx) => {
      loadCachedTexture(url, (tex, aspect) => {
        if (idx === frameIndex) {
          activeTex = tex;
          activeAspect = aspect;
        }
      });
    });
    loadCachedTexture(ninja.vfxSrc, (tex) => {
      vfxTex = tex;
    });
    if (ninja.depthLayers) {
      loadCachedTexture(ninja.depthLayers.bg, (tex) => { depthBgTex = tex; });
      loadCachedTexture(ninja.depthLayers.mid, (tex) => { depthMidTex = tex; });
      loadCachedTexture(ninja.depthLayers.fg, (tex) => { depthFgTex = tex; });
    } else {
      depthBgTex = null;
      depthMidTex = null;
      depthFgTex = null;
    }
  });

  // Sync active sprite texture whenever frameIndex ticks
  $effect(() => {
    const url = frameUrls[frameIndex % frameUrls.length] || ninja.frontSrc;
    loadCachedTexture(url, (tex, aspect) => {
      activeTex = tex;
      activeAspect = aspect;
    });
  });

  useTask((delta) => {
    const dt = Math.min(delta, 0.05);
    if (reducedMotion) {
      rigPosX = 0;
      rigPosY = 0;
      rigRotZ = 0;
      rigScaleX = 1;
      rigScaleY = 1;
      vfxOpacity = mode === 'combat' ? 0.6 : 0.25;
      return;
    }

    elapsed += dt;
    const frameInterval = mode === 'combat' ? 0.55 : (mode === 'patrol' ? 0.42 : 1.75);
    frameTimer += dt;
    if (frameTimer >= frameInterval) {
      frameTimer = 0;
      frameIndex = (frameIndex + 1) % frameUrls.length;
    }

    const px = pointerX * 0.14;
    const py = pointerY * 0.08;

    if (mode === 'combat') {
      const strikeWave = Math.sin(elapsed * 6.4);
      const breath = Math.sin(elapsed * 3.8);
      rigPosX = px + Math.sin(elapsed * 4.8) * 0.09;
      rigPosY = py + Math.abs(strikeWave) * 0.15;
      rigRotZ = -px * 0.35 + Math.cos(elapsed * 5.2) * 0.065;
      rigScaleX = 1.04 + breath * 0.032;
      rigScaleY = 1.02 - breath * 0.025 + Math.abs(strikeWave) * 0.04;
      vfxRotZ = elapsed * 1.45;
      vfxScale = 2.18 + Math.sin(elapsed * 5.4) * 0.18;
      vfxOpacity = 0.78 + Math.sin(elapsed * 6.0) * 0.16;
      shadowScaleX = 1.08 - Math.abs(strikeWave) * 0.22;
      shadowOpacity = 0.36 - Math.abs(strikeWave) * 0.1;
      sparkGroupRotY = elapsed * 1.9;
      sparkGroupPosY = Math.sin(elapsed * 4.2) * 0.12;
    } else if (mode === 'patrol') {
      const stride = Math.sin(elapsed * 7.2);
      rigPosX = px + Math.cos(elapsed * 3.6) * 0.11;
      rigPosY = py + Math.abs(stride) * 0.11;
      rigRotZ = -px * 0.25 + stride * 0.055;
      rigScaleX = 1.0 + Math.cos(elapsed * 7.2) * 0.025;
      rigScaleY = 1.0 - Math.cos(elapsed * 7.2) * 0.02;
      vfxRotZ = elapsed * 0.55;
      vfxScale = 1.72 + Math.sin(elapsed * 2.8) * 0.08;
      vfxOpacity = 0.36;
      shadowScaleX = 0.96 - Math.abs(stride) * 0.14;
      shadowOpacity = 0.3;
      sparkGroupRotY = elapsed * 0.9;
      sparkGroupPosY = Math.sin(elapsed * 2.4) * 0.07;
    } else {
      const breath = Math.sin(elapsed * 2.5);
      rigPosX = px * 0.8;
      rigPosY = py * 0.6 + breath * 0.045;
      rigRotZ = -px * 0.18 + Math.sin(elapsed * 1.35) * 0.018;
      rigScaleX = 1.0 - breath * 0.014;
      rigScaleY = 1.0 + breath * 0.022;
      vfxRotZ = elapsed * 0.32;
      vfxScale = 1.65 + breath * 0.07;
      vfxOpacity = 0.26 + (breath + 1) * 0.07;
      shadowScaleX = 0.92 - breath * 0.05;
      shadowOpacity = 0.28;
      sparkGroupRotY = elapsed * 0.45;
      sparkGroupPosY = breath * 0.05;
    }
  });

  onDestroy(() => {
    sparkGeometry.dispose();
    textureCache.forEach(({ tex }) => tex.dispose());
    textureCache.clear();
  });

  const fitDims = $derived.by(() => {
    const maxW = 2.55;
    const maxH = 2.05;
    const ar = Math.max(0.25, Math.min(4, activeAspect || 0.75));
    if (maxH * ar <= maxW) {
      return { w: maxH * ar, h: maxH };
    }
    return { w: maxW, h: maxW / ar };
  });
</script>

<T.PerspectiveCamera makeDefault position={[0, 0.04, 3.85]} fov={38} />
<T.AmbientLight intensity={1.25} />

<!-- Ground Contact Shadow responding to anime jump/breathing height -->
<T.Mesh position={[rigPosX * 0.55, -1.04, -0.1]} rotation={[-Math.PI / 2, 0, 0]} scale={[shadowScaleX, 0.46, 1]}>
  <T.CircleGeometry args={[0.68, 28]} />
  <T.MeshBasicMaterial color="#050811" transparent opacity={shadowOpacity} depthWrite={false} />
</T.Mesh>

<!-- 2D Combat VFX Aura Plane (06_COMBAT_VFX) behind Ninja -->
{#if vfxTex}
  <T.Mesh position={[rigPosX * 0.4, rigPosY * 0.35 - 0.02, -0.35]} rotation={[0, 0, vfxRotZ]} scale={[vfxScale, vfxScale, 1]}>
    <T.PlaneGeometry args={[1, 1]} />
    <T.MeshBasicMaterial map={vfxTex} transparent opacity={vfxOpacity} depthWrite={false} />
  </T.Mesh>
{/if}

<!-- Main 2D Anime Character Rig (Real 3-plane 07_DEPTH_LAYERS parallax or Multi-Frame Sprite) -->
{#if useDepthRig && depthBgTex && depthMidTex && depthFgTex}
  <T.Group position={[rigPosX, rigPosY, 0]} rotation={[0, 0, rigRotZ]} scale={[rigScaleX, rigScaleY, 1]}>
    <!-- Background cloak & legs depth layer -->
    <T.Mesh position={[-pointerX * 0.09, -pointerY * 0.04, -0.14]}>
      <T.PlaneGeometry args={[2.1, 2.1]} />
      <T.MeshBasicMaterial map={depthBgTex} transparent alphaTest={0.02} depthWrite={false} />
    </T.Mesh>
    <!-- Middle torso & arms depth layer -->
    <T.Mesh position={[0, 0, 0]}>
      <T.PlaneGeometry args={[2.1, 2.1]} />
      <T.MeshBasicMaterial map={depthMidTex} transparent alphaTest={0.02} depthWrite={false} />
    </T.Mesh>
    <!-- Foreground head & hair depth layer -->
    <T.Mesh position={[pointerX * 0.11, pointerY * 0.06, 0.14]}>
      <T.PlaneGeometry args={[2.1, 2.1]} />
      <T.MeshBasicMaterial map={depthFgTex} transparent alphaTest={0.02} depthWrite={false} />
    </T.Mesh>
  </T.Group>
{:else if activeTex}
  <T.Mesh position={[rigPosX, rigPosY, 0]} rotation={[0, 0, rigRotZ]} scale={[rigScaleX, rigScaleY, 1]}>
    <T.PlaneGeometry args={[fitDims.w, fitDims.h]} />
    <T.MeshBasicMaterial map={activeTex} transparent alphaTest={0.02} depthWrite={false} />
  </T.Mesh>
{/if}

<!-- Rising Orbiting Chakra Spark Particles -->
<T.Group position={[0, sparkGroupPosY, 0.18]} rotation={[0, sparkGroupRotY, 0]}>
  <T.Points geometry={sparkGeometry}>
    <T.PointsMaterial
      color={accentHex}
      size={mode === 'combat' ? 0.075 : 0.048}
      transparent
      opacity={mode === 'combat' ? 0.88 : 0.46}
      depthWrite={false}
      sizeAttenuation
    />
  </T.Points>
</T.Group>
