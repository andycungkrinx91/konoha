<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T, useTask } from '@threlte/core';
  import * as THREE from 'three';

  let {
    reducedMotion = false,
    lowPower = false,
    isDark = true
  }: {
    reducedMotion?: boolean;
    lowPower?: boolean;
    isDark?: boolean;
  } = $props();

  const MAX_PETALS = 90;
  const MAX_FIREFLIES = 48;

  // 360-degree painted anime twilight Konohagakure sky dome
  const skyGeo = new THREE.SphereGeometry(420, 32, 20);
  const skyMat = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    side: THREE.BackSide,
    fog: false,
    depthWrite: false
  });

  let skyMeshRef = $state<THREE.Mesh | undefined>(undefined);
  let petalMeshRef = $state<THREE.InstancedMesh | undefined>(undefined);
  let fireflyMeshRef = $state<THREE.InstancedMesh | undefined>(undefined);
  let loadedSkyTex: THREE.Texture | null = null;

  const loader = new THREE.TextureLoader();
  loader.load(
    '/models/konoha_sky.webp',
    (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      loadedSkyTex = tex;
      skyMat.map = tex;
      skyMat.needsUpdate = true;
    },
    undefined,
    (err) => {
      console.warn('[SakuraAtmosphere] Sky panorama unavailable, using twilight fallback:', err);
      skyMat.color.set('#141c38');
    }
  );

  // Drifting Sakura petals (single InstancedMesh)
  const petalGeo = new THREE.PlaneGeometry(0.62, 0.38);
  const petalMat = new THREE.MeshBasicMaterial({
    color: '#fbcfe8',
    transparent: true,
    opacity: 0.86,
    side: THREE.DoubleSide,
    depthWrite: false
  });

  interface PetalSeed {
    x: number;
    y: number;
    z: number;
    speedY: number;
    driftX: number;
    phase: number;
    scale: number;
  }

  const petalSeeds: PetalSeed[] = Array.from({ length: MAX_PETALS }, (_, i) => {
    const a = (i * 137.508) * (Math.PI / 180);
    const r = 10 + (i % 19) * 5.2;
    return {
      x: Math.cos(a) * r,
      y: -14 + ((i * 7.3) % 58),
      z: Math.sin(a) * r,
      speedY: 1.15 + (i % 5) * 0.28,
      driftX: 1.3 + (i % 4) * 0.35,
      phase: i * 0.71,
      scale: 0.75 + (i % 4) * 0.22
    };
  });

  // Warm golden twilight fireflies hovering around the 4 floating districts
  const fireflyGeo = new THREE.OctahedronGeometry(0.32, 0);
  const fireflyMat = new THREE.MeshBasicMaterial({
    color: '#fcd34d',
    transparent: true,
    opacity: 0.88,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  });

  const ISLAND_ANCHORS: readonly [number, number, number][] = [
    [0, 5, 0],
    [-56, 13, -36],
    [56, 10, -36],
    [0, -5, 56]
  ];

  interface FireflySeed {
    anchorIdx: number;
    radius: number;
    angle: number;
    height: number;
    speed: number;
    phase: number;
  }

  const fireflySeeds: FireflySeed[] = Array.from({ length: MAX_FIREFLIES }, (_, i) => ({
    anchorIdx: i % ISLAND_ANCHORS.length,
    radius: 5 + (i % 7) * 2.4,
    angle: (i * 2.39996) % (Math.PI * 2),
    height: 1.2 + (i % 5) * 2.1,
    speed: 0.28 + (i % 4) * 0.11,
    phase: i * 1.13
  }));

  const dummy = new THREE.Object3D();
  let elapsed = 0;

  useTask((delta) => {
    const dt = Math.min(0.05, delta);
    if (!reducedMotion) {
      elapsed += dt;
      if (skyMeshRef) {
        skyMeshRef.rotation.y += dt * 0.004;
      }
    }

    const activePetals = lowPower ? Math.floor(MAX_PETALS * 0.55) : MAX_PETALS;
    if (petalMeshRef) {
      for (let i = 0; i < MAX_PETALS; i += 1) {
        if (i >= activePetals) {
          dummy.position.set(0, -9999, 0);
          dummy.scale.setScalar(0.001);
          dummy.updateMatrix();
          petalMeshRef.setMatrixAt(i, dummy.matrix);
          continue;
        }
        const s = petalSeeds[i];
        const cycleY = ((s.y - elapsed * s.speedY + 24) % 62 + 62) % 62 - 20;
        const px = s.x + Math.sin(elapsed * 0.65 + s.phase) * 4.5 + ((elapsed * s.driftX) % 40) - 20;
        const pz = s.z + Math.cos(elapsed * 0.52 + s.phase) * 3.8;
        dummy.position.set(px, cycleY, pz);
        dummy.rotation.set(elapsed * 1.4 + s.phase, elapsed * 0.9 + s.phase, Math.sin(elapsed + s.phase));
        dummy.scale.setScalar(s.scale);
        dummy.updateMatrix();
        petalMeshRef.setMatrixAt(i, dummy.matrix);
      }
      petalMeshRef.instanceMatrix.needsUpdate = true;
    }

    const activeFireflies = lowPower ? Math.floor(MAX_FIREFLIES * 0.6) : MAX_FIREFLIES;
    if (fireflyMeshRef) {
      for (let i = 0; i < MAX_FIREFLIES; i += 1) {
        if (i >= activeFireflies) {
          dummy.position.set(0, -9999, 0);
          dummy.scale.setScalar(0.001);
          dummy.updateMatrix();
          fireflyMeshRef.setMatrixAt(i, dummy.matrix);
          continue;
        }
        const f = fireflySeeds[i];
        const anchor = ISLAND_ANCHORS[f.anchorIdx];
        const a = f.angle + elapsed * f.speed * 0.45;
        const bob = Math.sin(elapsed * 1.8 + f.phase) * 1.1;
        const twinkle = 0.65 + 0.45 * Math.sin(elapsed * 3.1 + f.phase);
        dummy.position.set(
          anchor[0] + Math.cos(a) * f.radius,
          anchor[1] + f.height + bob,
          anchor[2] + Math.sin(a) * f.radius
        );
        dummy.rotation.set(0, a, 0);
        dummy.scale.setScalar(twinkle);
        dummy.updateMatrix();
        fireflyMeshRef.setMatrixAt(i, dummy.matrix);
      }
      fireflyMeshRef.instanceMatrix.needsUpdate = true;
    }
  });

  onDestroy(() => {
    skyGeo.dispose();
    skyMat.dispose();
    if (loadedSkyTex) loadedSkyTex.dispose();
    petalGeo.dispose();
    petalMat.dispose();
    fireflyGeo.dispose();
    fireflyMat.dispose();
  });
</script>

<T.Mesh bind:ref={skyMeshRef} geometry={skyGeo} material={skyMat} renderOrder={-10} visible={isDark} />

<T.InstancedMesh
  bind:ref={petalMeshRef}
  args={[petalGeo, petalMat, MAX_PETALS]}
  frustumCulled={false}
/>

<T.InstancedMesh
  bind:ref={fireflyMeshRef}
  args={[fireflyGeo, fireflyMat, MAX_FIREFLIES]}
  frustumCulled={false}
/>
