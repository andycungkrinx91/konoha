<script module lang="ts">
  import * as THREE from 'three';
  import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

  const SHARED_GLTF_LOADER = new GLTFLoader();
  const SHARED_ISLAND_CACHE = new Map<string, Promise<THREE.Group>>();

  function loadCachedIslandGlb(url: string): Promise<THREE.Group> {
    const existing = SHARED_ISLAND_CACHE.get(url);
    if (existing) return existing;
    const promise = new Promise<THREE.Group>((resolve, reject) => {
      SHARED_GLTF_LOADER.load(
        url,
        (gltf) => {
          gltf.scene.traverse((child) => {
            const mesh = child as THREE.Mesh;
            if (!mesh.isMesh) return;
            mesh.castShadow = false;
            mesh.receiveShadow = false;
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            const converted = mats.map((m) => {
              const std = m as THREE.MeshStandardMaterial;
              if (!std || !('color' in std)) return m;
              const lambert = new THREE.MeshLambertMaterial({
                color: std.color.clone(),
                emissive: std.emissive ? std.emissive.clone() : new THREE.Color(0x000000),
                emissiveIntensity: std.emissiveIntensity ?? 1
              });
              std.dispose();
              return lambert;
            });
            mesh.material = Array.isArray(mesh.material) ? converted : converted[0];
          });
          resolve(gltf.scene);
        },
        undefined,
        (err) => {
          SHARED_ISLAND_CACHE.delete(url);
          reject(err);
        }
      );
    });
    SHARED_ISLAND_CACHE.set(url, promise);
    return promise;
  }
</script>

<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T, useTask } from '@threlte/core';
  import type { IslandDefinition, IslandId } from './islandLayout.ts';

  let {
    island,
    selected = false,
    hasWorking = false,
    reducedMotion = false,
    onSelectIsland = (() => {}) as (id: IslandId) => void,
    children
  }: {
    island: IslandDefinition;
    selected?: boolean;
    hasWorking?: boolean;
    reducedMotion?: boolean;
    onSelectIsland?: (id: IslandId) => void;
    children?: any;
  } = $props();

  let hovered = $state(false);
  let rootGroupRef = $state<THREE.Group | undefined>(undefined);
  let gliderGroupRef = $state<THREE.Group | undefined>(undefined);
  let glbModel = $state<THREE.Group | null>(null);
  let elapsed = 0;

  const phaseOffset = $derived(
    island.id === 'command' ? 0 : island.id === 'engineering' ? 1.4 : island.id === 'intel' ? 2.8 : 4.2
  );
  const deckRadius = $derived(island.radius);
  const rimOpacity = $derived(selected || hovered || hasWorking ? 0.88 : 0.34);

  const rimGeo = $derived(new THREE.TorusGeometry(deckRadius * 1.01, 0.24, 8, 36));
  const fallbackGeo = $derived(new THREE.CylinderGeometry(deckRadius, deckRadius * 0.88, 1.8, 18));

  $effect(() => {
    const g1 = rimGeo;
    const g2 = fallbackGeo;
    return () => {
      g1.dispose();
      g2.dispose();
    };
  });

  $effect(() => {
    const url = `/models/konoha_${island.id}.glb`;
    let cancelled = false;
    loadCachedIslandGlb(url)
      .then((template) => {
        if (cancelled) return;
        glbModel = template.clone(true);
      })
      .catch((err) => {
        console.warn(`[IslandPlatform] Failed to load ${url}:`, err);
      });
    return () => {
      cancelled = true;
    };
  });

  useTask((delta) => {
    if (reducedMotion) return;
    elapsed += Math.min(0.05, delta);
    if (rootGroupRef) {
      rootGroupRef.position.y = island.position[1] + Math.sin(elapsed * 0.65 + phaseOffset) * 0.36;
    }
    if (gliderGroupRef) {
      const a = elapsed * 0.55;
      gliderGroupRef.position.set(Math.cos(a) * 8.4, 12.2 + Math.sin(a * 2) * 0.65, Math.sin(a) * 7.2);
      gliderGroupRef.rotation.y = -a;
    }
  });

  onDestroy(() => {
    rimGeo.dispose();
    fallbackGeo.dispose();
  });
</script>

<T.Group
  bind:ref={rootGroupRef}
  position={[island.position[0], island.position[1], island.position[2]]}
  onclick={(e: any) => {
    e?.stopPropagation?.();
    onSelectIsland(island.id);
  }}
  onpointerenter={() => { hovered = true; }}
  onpointerleave={() => { hovered = false; }}
>
  {#if glbModel}
    <T is={glbModel} />
  {:else}
    <T.Mesh geometry={fallbackGeo}>
      <T.MeshLambertMaterial color="#3b4d3e" flatShading />
    </T.Mesh>
  {/if}

  <!-- Subtle glowing district chakra rim ring (illuminates on selection/hover/active work) -->
  <T.Mesh geometry={rimGeo} position={[0, 0.82, 0]} rotation.x={Math.PI / 2}>
    <T.MeshBasicMaterial
      color={selected || hovered ? '#fde68a' : island.accent}
      transparent
      opacity={rimOpacity}
    />
  </T.Mesh>

  <!-- Subtle hovering scout glider orbiting above Intel Courtyard -->
  {#if island.landmark === 'archives'}
    <T.Group bind:ref={gliderGroupRef} position={[8.4, 12.2, 0]}>
      <T.Mesh rotation.x={Math.PI / 2}>
        <T.ConeGeometry args={[1.1, 3.2, 4]} />
        <T.MeshLambertMaterial color="#fef3c7" emissive="#f59e0b" emissiveIntensity={0.45} />
      </T.Mesh>
    </T.Group>
  {/if}

  {#if children}
    {@render children()}
  {/if}
</T.Group>
