<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T, useTask } from '@threlte/core';
  import * as THREE from 'three';
  import type { AnimeMotionMode, NinjaProfile } from './ninjaRoster.ts';
  import {
    computeContainFit,
    evaluateNinjaKinematics,
    normalizeMotionMode,
    resolveNinjaPoseUrl,
    smoothstep,
    type NinjaPoseKey
  } from './ninjaKinematics.ts';

  let {
    ninja,
    mode = 'idle' as AnimeMotionMode,
    pointerX = 0,
    pointerY = 0,
    reducedMotion = false,
    accentHex = '#38bdf8',
    onPhaseChange = null as ((phase: string) => void) | null
  }: {
    ninja: NinjaProfile;
    mode?: AnimeMotionMode;
    pointerX?: number;
    pointerY?: number;
    reducedMotion?: boolean;
    accentHex?: string;
    onPhaseChange?: ((phase: string) => void) | null;
  } = $props();

  const CROSSFADE_SEC = 0.2;
  const ALL_POSE_KEYS: NinjaPoseKey[] = ['front', 'action', 'walk', 'crouch', 'jump', 'fall', 'dash', 'work', 'ult'];

  const loader = new THREE.TextureLoader();
  const textureCache = new Map<string, { tex: THREE.Texture; aspect: number }>();

  let currPoseKey = $state<NinjaPoseKey>('front');
  let currTex = $state<THREE.Texture | null>(null);
  let currAspect = $state(0.75);
  let prevTex = $state<THREE.Texture | null>(null);
  let prevAspect = $state(0.75);
  let blendAlpha = $state(1);

  let vfxTex = $state<THREE.Texture | null>(null);
  let depthBgTex = $state<THREE.Texture | null>(null);
  let depthMidTex = $state<THREE.Texture | null>(null);
  let depthFgTex = $state<THREE.Texture | null>(null);

  // Continuous 60fps 2D anime kinematics state
  let rigPosX = $state(0);
  let rigPosY = $state(0);
  let rigVx = $state(0);
  let rigVy = $state(0);
  let rigFacing = $state(1);
  let rigRotZ = $state(0);
  let rigScaleX = $state(1);
  let rigScaleY = $state(1);

  let vfxRotZ = $state(0);
  let vfxScale = $state(1.7);
  let vfxOpacity = $state(0.32);

  let shadowScaleX = $state(0.95);
  let shadowOpacity = $state(0.3);
  let afterimageOpacity = $state(0);
  let blinkOpacity = $state(0);

  let sparkGroupRotY = $state(0);
  let sparkGroupPosY = $state(0);

  let elapsed = 0;
  let blendElapsed = CROSSFADE_SEC;
  let lastReportedPhase = '';

  const canonicalMode = $derived(normalizeMotionMode(mode));
  const useDepthRig = $derived(
    canonicalMode === 'idle' && Boolean(ninja.depthLayers && depthBgTex && depthMidTex && depthFgTex)
  );

  const currDims = $derived(computeContainFit(currAspect, 2.42, 1.98));
  const prevDims = $derived(computeContainFit(prevAspect, 2.42, 1.98));

  // Orbiting 2D chakra spark cloud
  const SPARK_COUNT = 28;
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

  function loadCachedTexture(url: string, onReady?: (tex: THREE.Texture, aspect: number) => void) {
    if (!url) return;
    const hit = textureCache.get(url);
    if (hit) {
      if (onReady) onReady(hit.tex, hit.aspect);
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
        if (onReady) onReady(tex, aspect);
      },
      undefined,
      (err) => {
        console.warn(`[ThrelteNinja2DScene] Texture load failed for ${url}:`, err);
      }
    );
  }

  function transitionToPose(nextKey: NinjaPoseKey) {
    if (nextKey === currPoseKey && currTex) return;
    const targetUrl = resolveNinjaPoseUrl(ninja, nextKey);
    const prevSnapshot = currTex;
    const prevAspectSnapshot = currAspect;
    currPoseKey = nextKey;

    loadCachedTexture(targetUrl, (tex, aspect) => {
      // Ignore stale async callbacks if pose already moved on
      if (currPoseKey !== nextKey) return;
      if (prevSnapshot && prevSnapshot !== tex && !reducedMotion) {
        prevTex = prevSnapshot;
        prevAspect = prevAspectSnapshot;
        blendElapsed = 0;
        blendAlpha = 0;
      } else {
        prevTex = null;
        blendElapsed = CROSSFADE_SEC;
        blendAlpha = 1;
      }
      currTex = tex;
      currAspect = aspect;
    });
  }

  // Preload every kinematic pose + VFX + depth layers whenever ninja switches
  $effect(() => {
    const activeNinja = ninja;
    const initialKin = evaluateNinjaKinematics(canonicalMode, 0, 0, 0, reducedMotion);
    elapsed = 0;
    prevTex = null;
    blendElapsed = CROSSFADE_SEC;
    blendAlpha = 1;
    currPoseKey = initialKin.poseKey;

    for (const key of ALL_POSE_KEYS) {
      const url = resolveNinjaPoseUrl(activeNinja, key);
      loadCachedTexture(url, (tex, aspect) => {
        if (key === currPoseKey) {
          currTex = tex;
          currAspect = aspect;
        }
      });
    }
    loadCachedTexture(activeNinja.vfxSrc, (tex) => {
      vfxTex = tex;
    });
    if (activeNinja.depthLayers) {
      loadCachedTexture(activeNinja.depthLayers.bg, (tex) => { depthBgTex = tex; });
      loadCachedTexture(activeNinja.depthLayers.mid, (tex) => { depthMidTex = tex; });
      loadCachedTexture(activeNinja.depthLayers.fg, (tex) => { depthFgTex = tex; });
    } else {
      depthBgTex = null;
      depthMidTex = null;
      depthFgTex = null;
    }
  });

  useTask((delta) => {
    const dt = Math.min(delta, 0.05);
    if (!reducedMotion) {
      elapsed += dt;
    }

    const kin = evaluateNinjaKinematics(canonicalMode, elapsed, pointerX, pointerY, reducedMotion);

    if (kin.poseKey !== currPoseKey || !currTex) {
      transitionToPose(kin.poseKey);
    }

    if (blendElapsed < CROSSFADE_SEC && prevTex) {
      blendElapsed = Math.min(CROSSFADE_SEC, blendElapsed + dt);
      blendAlpha = smoothstep(0, 1, blendElapsed / CROSSFADE_SEC);
      if (blendElapsed >= CROSSFADE_SEC) {
        prevTex = null;
        blendAlpha = 1;
      }
    } else {
      blendAlpha = 1;
    }

    rigPosX = kin.x;
    rigPosY = kin.y;
    rigVx = kin.vx;
    rigVy = kin.vy;
    rigFacing = kin.facing;
    rigRotZ = kin.rotZ;
    rigScaleX = kin.scaleX;
    rigScaleY = kin.scaleY;

    vfxRotZ = kin.vfxRotZ;
    vfxScale = kin.vfxScale;
    vfxOpacity = kin.vfxOpacity;
    shadowScaleX = kin.shadowScaleX;
    shadowOpacity = kin.shadowOpacity;
    afterimageOpacity = kin.afterimageOpacity;
    blinkOpacity = kin.blinkOpacity || 0;

    if (!reducedMotion) {
      sparkGroupRotY += dt * kin.sparkSpeed;
      sparkGroupPosY = Math.sin(elapsed * 3.1) * 0.1 + kin.y * 0.25;
    }

    if (kin.phaseLabel !== lastReportedPhase) {
      lastReportedPhase = kin.phaseLabel;
      if (onPhaseChange) onPhaseChange(kin.phaseLabel);
    }
  });

  onDestroy(() => {
    sparkGeometry.dispose();
    textureCache.forEach(({ tex }) => tex.dispose());
    textureCache.clear();
  });
</script>

<T.PerspectiveCamera makeDefault position={[0, 0.08, 4.15]} fov={39} />
<T.AmbientLight intensity={1.25} />

<!-- Ground Contact Shadow continuously tracking jump height, sprint X, and landing squash -->
<T.Mesh position={[rigPosX * 0.92, -1.04, -0.1]} rotation={[-Math.PI / 2, 0, 0]} scale={[shadowScaleX, 0.46, 1]}>
  <T.CircleGeometry args={[0.68, 28]} />
  <T.MeshBasicMaterial color="#050811" transparent opacity={shadowOpacity} depthWrite={false} />
</T.Mesh>

<!-- 2D Combat / Chakra VFX Aura Plane behind Ninja -->
{#if vfxTex}
  <T.Mesh position={[rigPosX * 0.65, rigPosY * 0.55 - 0.02, -0.35]} rotation={[0, 0, vfxRotZ]} scale={[vfxScale, vfxScale, 1]}>
    <T.PlaneGeometry args={[1, 1]} />
    <T.MeshBasicMaterial map={vfxTex} transparent opacity={vfxOpacity} depthWrite={false} />
  </T.Mesh>
{/if}

<!-- Velocity-Trailing Anime Motion Afterimages during Sprint, Jump/Fall, and Shadow Dash -->
{#if !reducedMotion && !useDepthRig && currTex && afterimageOpacity > 0.04}
  <T.Group
    position={[rigPosX - rigVx * 0.085, rigPosY - rigVy * 0.055, -0.08]}
    rotation={[0, 0, rigRotZ * 0.92]}
    scale={[rigFacing * rigScaleX, rigScaleY, 1]}
  >
    <T.Mesh>
      <T.PlaneGeometry args={[currDims.w, currDims.h]} />
      <T.MeshBasicMaterial
        map={currTex}
        color={accentHex}
        transparent
        opacity={afterimageOpacity * 0.52}
        depthWrite={false}
      />
    </T.Mesh>
  </T.Group>
  <T.Group
    position={[rigPosX - rigVx * 0.17, rigPosY - rigVy * 0.11, -0.14]}
    rotation={[0, 0, rigRotZ * 0.84]}
    scale={[rigFacing * rigScaleX * 0.98, rigScaleY * 0.98, 1]}
  >
    <T.Mesh>
      <T.PlaneGeometry args={[currDims.w, currDims.h]} />
      <T.MeshBasicMaterial
        map={currTex}
        color={accentHex}
        transparent
        opacity={afterimageOpacity * 0.25}
        depthWrite={false}
      />
    </T.Mesh>
  </T.Group>
{/if}

<!-- Main 2D Anime Character Rig: Real 3-plane 07_DEPTH_LAYERS parallax (Kage Idle) or Smooth Dual-Plane Cross-Fade Rig -->
{#if useDepthRig && depthBgTex && depthMidTex && depthFgTex}
  <T.Group position={[rigPosX, rigPosY, 0]} rotation={[0, 0, rigRotZ]} scale={[rigFacing * rigScaleX, rigScaleY, 1]}>
    <T.Mesh position={[-pointerX * 0.09, -pointerY * 0.04, -0.14]}>
      <T.PlaneGeometry args={[2.05, 2.05]} />
      <T.MeshBasicMaterial map={depthBgTex} transparent alphaTest={0.02} depthWrite={false} />
    </T.Mesh>
    <T.Mesh position={[0, 0, 0]}>
      <T.PlaneGeometry args={[2.05, 2.05]} />
      <T.MeshBasicMaterial map={depthMidTex} transparent alphaTest={0.02} depthWrite={false} />
    </T.Mesh>
    <T.Mesh position={[pointerX * 0.11, pointerY * 0.06, 0.14]}>
      <T.PlaneGeometry args={[2.05, 2.05]} />
      <T.MeshBasicMaterial map={depthFgTex} transparent alphaTest={0.02} depthWrite={false} />
    </T.Mesh>
  </T.Group>
{:else}
  <T.Group position={[rigPosX, rigPosY, 0]} rotation={[0, 0, rigRotZ]} scale={[rigFacing * rigScaleX, rigScaleY, 1]}>
    {#if prevTex && blendAlpha < 0.995}
      <T.Mesh position={[0, 0, -0.01]}>
        <T.PlaneGeometry args={[prevDims.w, prevDims.h]} />
        <T.MeshBasicMaterial
          map={prevTex}
          transparent
          opacity={1 - blendAlpha}
          depthWrite={false}
        />
      </T.Mesh>
    {/if}
    {#if currTex}
      <T.Mesh position={[0, 0, 0]}>
        <T.PlaneGeometry args={[currDims.w, currDims.h]} />
        <T.MeshBasicMaterial
          map={currTex}
          transparent
          opacity={blendAlpha}
          depthWrite={false}
        />
      </T.Mesh>
      {#if blinkOpacity > 0.04}
        <T.Mesh position={[0, currDims.h * 0.22, 0.02]}>
          <T.PlaneGeometry args={[currDims.w * 0.28, currDims.h * 0.045]} />
          <T.MeshBasicMaterial color="#0f172a" transparent opacity={blinkOpacity * 0.65} depthWrite={false} />
        </T.Mesh>
      {/if}
    {/if}
  </T.Group>
{/if}

<!-- Rising Orbiting Chakra Spark Particles -->
<T.Group position={[rigPosX * 0.4, sparkGroupPosY, 0.18]} rotation={[0, sparkGroupRotY, 0]}>
  <T.Points geometry={sparkGeometry}>
    <T.PointsMaterial
      color={accentHex}
      size={canonicalMode === 'combat' ? 0.075 : (canonicalMode === 'jump' ? 0.062 : 0.048)}
      transparent
      opacity={canonicalMode === 'combat' ? 0.88 : (canonicalMode === 'idle' ? 0.44 : 0.68)}
      depthWrite={false}
      sizeAttenuation
    />
  </T.Points>
</T.Group>
