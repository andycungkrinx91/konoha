<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T } from '@threlte/core';
  import * as THREE from 'three';
  import {
    disposeObjectTree,
    type EpisodeFrameState,
    type EpisodeVfxTheme
  } from './threlteEpisodeDirector.ts';

  let { frameState }: { frameState: EpisodeFrameState } = $props();

  const PARTICLE_COUNT = 72;
  const SPEEDLINE_COUNT = 48;

  const scratchDummy = new THREE.Object3D();

  const SEAL_COLORS = {
    cyberpunk: new THREE.Color(2.4, 0.75, 2.8),
    sunset: new THREE.Color(2.6, 1.35, 0.45),
    default: new THREE.Color(0.65, 2.2, 2.9)
  };

  const PARTICLE_COLORS: Record<EpisodeVfxTheme, THREE.Color> = {
    none: new THREE.Color(1.1, 1.15, 1.25),
    ambient: new THREE.Color(1.1, 1.15, 1.25),
    dust_motes: new THREE.Color(1.35, 1.2, 0.88),
    petals: new THREE.Color(1.25, 0.82, 0.96),
    rain: new THREE.Color(0.85, 1.15, 1.45),
    embers: new THREE.Color(2.4, 0.95, 0.35),
    runic: new THREE.Color(1.9, 1.75, 1.35)
  };

  const particleSeeds = Array.from({ length: PARTICLE_COUNT }, (_, i) => ({
    angle: (i / PARTICLE_COUNT) * Math.PI * 2,
    xSpread: -4.2 + ((i * 41) % 100) * 0.084,
    radius: 1.4 + ((i * 37) % 100) * 0.032,
    baseY: -0.3 + ((i * 53) % 100) * 0.034,
    baseZ: -0.45 + ((i * 29) % 100) * 0.018,
    speed: 0.45 + ((i * 17) % 10) * 0.12,
    phase: i * 0.6180339
  }));

  const speedLineSeeds = Array.from({ length: SPEEDLINE_COUNT }, (_, i) => ({
    angle: (i / SPEEDLINE_COUNT) * Math.PI * 2,
    radius: 2.3 + ((i * 19) % 10) * 0.18,
    z: -0.3 + ((i * 13) % 10) * 0.16,
    len: 0.75 + ((i * 11) % 7) * 0.22,
    phase: i * 0.37
  }));

  let vfxGroup = $state<THREE.Group | undefined>(undefined);
  let particleMesh = $state<THREE.InstancedMesh | undefined>(undefined);
  let speedLineMesh = $state<THREE.InstancedMesh | undefined>(undefined);

  const vfxTheme = $derived<EpisodeVfxTheme>(frameState.vfxTheme);
  const showRunicSeal = $derived(vfxTheme === 'runic');
  const showSpeedLines = $derived(vfxTheme === 'runic' && (frameState.beatPulse > 0.12 || frameState.trauma > 0.2));
  const showParticles = $derived(vfxTheme !== 'none');

  const hdrSealColor = $derived(
    frameState.lightingPreset === 'cyberpunk'
      ? SEAL_COLORS.cyberpunk
      : frameState.lightingPreset === 'sunset'
        ? SEAL_COLORS.sunset
        : SEAL_COLORS.default
  );
  const particleColor = $derived(PARTICLE_COLORS[vfxTheme] || PARTICLE_COLORS.ambient);

  export function syncVfx(state: EpisodeFrameState): void {
    const t = state.timeSec;
    const theme = state.vfxTheme;

    if (particleMesh && theme !== 'none') {
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const s = particleSeeds[i];
        if (theme === 'rain') {
          const x = s.xSpread + ((t * 0.9 + s.phase) % 1.4) - 0.7;
          const y = 3.2 - ((s.baseY + t * 4.4 * s.speed + 2.5) % 4.0);
          scratchDummy.position.set(x, y, s.baseZ);
          scratchDummy.rotation.set(0, 0, -0.22);
          scratchDummy.scale.set(0.014, 0.36, 0.01);
        } else if (theme === 'petals') {
          const x = s.xSpread + Math.sin(t * 0.85 + s.phase) * 0.65;
          const y = 2.8 - ((s.baseY + t * 0.42 * s.speed + 2.2) % 3.6);
          scratchDummy.position.set(x, y, s.baseZ);
          scratchDummy.rotation.set(
            Math.sin(t * 1.9 + s.phase) * 0.9,
            t * 0.8 + s.phase,
            Math.cos(t * 1.4 + s.phase) * 0.7
          );
          scratchDummy.scale.set(0.075, 0.055, 0.015);
        } else if (theme === 'embers') {
          const x = s.xSpread * 0.85 + Math.sin(t * 1.7 + s.phase) * 0.35;
          const y = ((s.baseY + t * 0.95 * s.speed + 1.2) % 3.4) - 0.5;
          scratchDummy.position.set(x, y, s.baseZ);
          scratchDummy.rotation.set(0, 0, Math.sin(t * 2.5 + s.phase) * 0.4);
          scratchDummy.scale.set(0.042, 0.068, 0.02);
        } else if (theme === 'runic') {
          const theta = s.angle + t * s.speed * 0.55;
          const r = s.radius + Math.sin(t * 1.4 + s.phase) * 0.35;
          const y = ((s.baseY + t * 0.48 * s.speed + 1.4) % 3.2) - 0.6;
          scratchDummy.position.set(Math.cos(theta) * r, y, s.baseZ + Math.cos(theta) * 0.35);
          scratchDummy.rotation.set(
            Math.sin(t * 3.1 + s.phase) * 0.8,
            theta + Math.cos(t * 2.2 + s.phase) * 0.5,
            Math.sin(t * 2.7 + s.phase) * 0.65
          );
          scratchDummy.scale.set(0.11, 0.24, 0.02);
        } else {
          const x = s.xSpread + Math.sin(t * 0.4 + s.phase) * 0.4;
          const y = 0.2 + ((s.baseY + t * 0.14 * s.speed + 1.6) % 2.6);
          scratchDummy.position.set(x, y, s.baseZ);
          scratchDummy.rotation.set(0, 0, t * 0.2 + s.phase);
          const pulse = 0.028 + Math.sin(t * 1.8 + s.phase) * 0.01;
          scratchDummy.scale.set(pulse, pulse, 0.01);
        }
        scratchDummy.updateMatrix();
        particleMesh.setMatrixAt(i, scratchDummy.matrix);
      }
      particleMesh.instanceMatrix.needsUpdate = true;
    }

    if (speedLineMesh && theme === 'runic') {
      const surge = 1 + state.beatPulse * 0.9;
      const visibleStrength = state.beatPulse > 0.12 || state.trauma > 0.2 ? 1 : 0;
      for (let i = 0; i < SPEEDLINE_COUNT; i++) {
        const s = speedLineSeeds[i];
        const r = s.radius * (1.15 - state.beatPulse * 0.18);
        const x = Math.cos(s.angle) * r;
        const y = 0.95 + Math.sin(s.angle) * (r * 0.62);
        scratchDummy.position.set(x, y, s.z);
        scratchDummy.rotation.set(0, 0, s.angle + Math.PI / 2);
        scratchDummy.scale.set(0.018 * visibleStrength, s.len * surge * visibleStrength, 0.018);
        scratchDummy.updateMatrix();
        speedLineMesh.setMatrixAt(i, scratchDummy.matrix);
      }
      speedLineMesh.instanceMatrix.needsUpdate = true;
    }
  }

  $effect(() => {
    syncVfx(frameState);
  });

  onDestroy(() => {
    disposeObjectTree(vfxGroup);
  });
</script>

<T.Group bind:ref={vfxGroup}>
  {#if showRunicSeal}
    <T.Group position={[0, -0.46, 0.1]} rotation.x={-Math.PI / 2} rotation.z={frameState.timeSec * 0.65}>
      <T.Mesh>
        <T.RingGeometry args={[1.65, 1.82, 48]} />
        <T.MeshBasicMaterial
          color={hdrSealColor}
          toneMapped={false}
          transparent
          opacity={0.78 + frameState.beatPulse * 0.22}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </T.Mesh>
      <T.Mesh position={[0, 0, 0.02]} rotation.z={-frameState.timeSec * 1.15}>
        <T.RingGeometry args={[2.25, 2.34, 64]} />
        <T.MeshBasicMaterial
          color={hdrSealColor}
          toneMapped={false}
          transparent
          opacity={0.56 + frameState.beatPulse * 0.3}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </T.Mesh>
    </T.Group>
  {/if}

  {#if showParticles}
    <T.InstancedMesh bind:ref={particleMesh} args={[undefined, undefined, PARTICLE_COUNT]} frustumCulled={false}>
      <T.PlaneGeometry args={[1, 1]} />
      <T.MeshBasicMaterial
        color={particleColor}
        toneMapped={false}
        transparent
        opacity={vfxTheme === 'dust_motes' || vfxTheme === 'ambient' ? 0.58 : 0.88}
        blending={vfxTheme === 'embers' || vfxTheme === 'runic' ? THREE.AdditiveBlending : THREE.NormalBlending}
        side={THREE.DoubleSide}
        depthWrite={false}
      />
    </T.InstancedMesh>
  {/if}

  {#if showSpeedLines}
    <T.InstancedMesh bind:ref={speedLineMesh} args={[undefined, undefined, SPEEDLINE_COUNT]} frustumCulled={false}>
      <T.PlaneGeometry args={[1, 1]} />
      <T.MeshBasicMaterial
        color={hdrSealColor}
        toneMapped={false}
        transparent
        opacity={0.7}
        blending={THREE.AdditiveBlending}
        side={THREE.DoubleSide}
        depthWrite={false}
      />
    </T.InstancedMesh>
  {/if}
</T.Group>
