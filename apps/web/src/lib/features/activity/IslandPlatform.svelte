<script lang="ts">
  import { T, useTask } from '@threlte/core';
  import * as THREE from 'three';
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
  let bobY = $state(0);
  let gliderAngle = $state(0);
  let elapsed = 0;

  const phaseOffset = $derived(
    island.id === 'command' ? 0 : island.id === 'engineering' ? 1.4 : island.id === 'intel' ? 2.8 : 4.2
  );
  const rimEmissive = $derived(selected || hovered || hasWorking ? 1.55 : 0.85);
  const deckRadius = $derived(island.radius);

  useTask((delta) => {
    if (reducedMotion) return;
    elapsed += Math.min(0.05, delta);
    bobY = Math.sin(elapsed * 0.65 + phaseOffset) * 0.45;
    if (island.landmark === 'archives') {
      gliderAngle = elapsed * 0.55;
    }
  });
</script>

<T.Group
  position={[island.position[0], island.position[1] + bobY, island.position[2]]}
  onclick={(e: any) => {
    e?.stopPropagation?.();
    onSelectIsland(island.id);
  }}
  onpointerenter={() => { hovered = true; }}
  onpointerleave={() => { hovered = false; }}
>
  <!-- Floating Rocky Underside Strata -->
  <T.Mesh position={[0, -deckRadius * 0.48, 0]} rotation.x={Math.PI}>
    <T.ConeGeometry args={[deckRadius * 0.94, deckRadius * 0.92, 9]} />
    <T.MeshStandardMaterial color="#182234" roughness={0.86} metalness={0.18} flatShading />
  </T.Mesh>
  <T.Mesh position={[-deckRadius * 0.42, -deckRadius * 0.34, deckRadius * 0.24]}>
    <T.DodecahedronGeometry args={[deckRadius * 0.26, 0]} />
    <T.MeshStandardMaterial color="#111a2b" roughness={0.9} metalness={0.12} flatShading />
  </T.Mesh>
  <T.Mesh position={[deckRadius * 0.45, -deckRadius * 0.36, -deckRadius * 0.22]}>
    <T.DodecahedronGeometry args={[deckRadius * 0.24, 0]} />
    <T.MeshStandardMaterial color="#131e31" roughness={0.9} metalness={0.12} flatShading />
  </T.Mesh>

  <!-- Levitation Chakra Core Beneath Island -->
  <T.Mesh position={[0, -deckRadius * 0.98, 0]}>
    <T.OctahedronGeometry args={[1.65, 0]} />
    <T.MeshBasicMaterial color={island.accent} transparent opacity={0.82} />
  </T.Mesh>

  <!-- Main Tech Platform Deck -->
  <T.Mesh position={[0, 0, 0]}>
    <T.CylinderGeometry args={[deckRadius, deckRadius * 0.92, 1.8, 28]} />
    <T.MeshStandardMaterial color="#0f172a" roughness={0.48} metalness={0.55} />
  </T.Mesh>

  <!-- Inner Recessed Courtyard Pad -->
  <T.Mesh position={[0, 0.92, 0]} rotation.x={-Math.PI / 2}>
    <T.CircleGeometry args={[deckRadius * 0.78, 32]} />
    <T.MeshStandardMaterial color="#132036" roughness={0.58} metalness={0.35} />
  </T.Mesh>

  <!-- Glowing Outer Rim Ring -->
  <T.Mesh position={[0, 0.92, 0]} rotation.x={Math.PI / 2}>
    <T.TorusGeometry args={[deckRadius * 0.96, selected || hovered ? 0.36 : 0.24, 10, 48]} />
    <T.MeshStandardMaterial
      color={island.accent}
      emissive={island.accent}
      emissiveIntensity={rimEmissive}
      roughness={0.2}
      metalness={0.4}
    />
  </T.Mesh>

  <!-- Soft Inner Accent Trace Ring -->
  <T.Mesh position={[0, 0.95, 0]} rotation.x={-Math.PI / 2}>
    <T.RingGeometry args={[deckRadius * 0.72, deckRadius * 0.75, 40]} />
    <T.MeshBasicMaterial color={island.accent} transparent opacity={hasWorking ? 0.55 : 0.24} side={THREE.DoubleSide} />
  </T.Mesh>

  <!-- Division-Specific Landmarks & Props -->
  {#if island.landmark === 'workstations'}
    <!-- Engineering & Labs: Curved Holo-Screen + Forge Console -->
    <T.Group position={[0, 1.0, -9.8]}>
      <T.Mesh position={[0, 1.1, 0]}>
        <T.BoxGeometry args={[8.4, 1.5, 1.4]} />
        <T.MeshStandardMaterial color="#1e293b" roughness={0.4} metalness={0.6} />
      </T.Mesh>
      <T.Mesh position={[0, 4.4, -0.35]}>
        <T.PlaneGeometry args={[8.8, 4.2]} />
        <T.MeshBasicMaterial
          color="#a855f7"
          transparent
          opacity={hasWorking ? 0.42 : 0.22}
          side={THREE.DoubleSide}
        />
      </T.Mesh>
      <T.Mesh position={[0, 4.4, -0.4]}>
        <T.BoxGeometry args={[9.2, 4.5, 0.16]} />
        <T.MeshStandardMaterial color="#1e1b4b" emissive="#7e22ce" emissiveIntensity={0.65} wireframe />
      </T.Mesh>
    </T.Group>
  {:else if island.landmark === 'archives'}
    <!-- Intel Courtyard: Twin Scroll Archive Pillars + Lanterns + Hovering Scout Glider -->
    {#each [-6.8, 6.8] as px}
      <T.Group position={[px, 0.9, -7.8]}>
        <T.Mesh position={[0, 2.7, 0]}>
          <T.BoxGeometry args={[2.2, 5.4, 1.6]} />
          <T.MeshStandardMaterial color="#172536" roughness={0.5} metalness={0.45} />
        </T.Mesh>
        <T.Mesh position={[0, 5.8, 0]}>
          <T.OctahedronGeometry args={[0.75, 0]} />
          <T.MeshBasicMaterial color="#10b981" />
        </T.Mesh>
      </T.Group>
    {/each}
    <!-- Hovering Scout Glider Orbiting Intel Courtyard -->
    <T.Group position={[Math.cos(gliderAngle) * 7.2, 10.6 + Math.sin(gliderAngle * 2) * 0.6, Math.sin(gliderAngle) * 6.4]} rotation.y={-gliderAngle}>
      <T.Mesh rotation.x={Math.PI / 2}>
        <T.ConeGeometry args={[1.15, 3.6, 3]} />
        <T.MeshStandardMaterial color="#34d399" emissive="#10b981" emissiveIntensity={0.85} roughness={0.3} metalness={0.5} />
      </T.Mesh>
    </T.Group>
  {:else if island.landmark === 'gate'}
    <!-- Security Perimeter: Barrier Gate Arch + Twin Sealing Obelisks + Braziers -->
    <T.Group position={[0, 0.9, 6.4]}>
      <T.Mesh position={[-5.4, 4.2, 0]}>
        <T.BoxGeometry args={[1.5, 8.4, 1.5]} />
        <T.MeshStandardMaterial color="#1f2937" roughness={0.45} metalness={0.55} />
      </T.Mesh>
      <T.Mesh position={[5.4, 4.2, 0]}>
        <T.BoxGeometry args={[1.5, 8.4, 1.5]} />
        <T.MeshStandardMaterial color="#1f2937" roughness={0.45} metalness={0.55} />
      </T.Mesh>
      <T.Mesh position={[0, 8.6, 0]}>
        <T.BoxGeometry args={[13.6, 1.1, 1.8]} />
        <T.MeshStandardMaterial color="#7f1d1d" emissive="#f43f5e" emissiveIntensity={0.72} roughness={0.35} metalness={0.45} />
      </T.Mesh>
      {#each [-7.8, 7.8] as bx}
        <T.Mesh position={[bx, 1.2, -1.8]}>
          <T.CylinderGeometry args={[0.9, 0.65, 2.2, 8]} />
          <T.MeshStandardMaterial color="#1e293b" roughness={0.5} metalness={0.6} />
        </T.Mesh>
        <T.Mesh position={[bx, 2.8, -1.8]}>
          <T.OctahedronGeometry args={[0.7, 0]} />
          <T.MeshBasicMaterial color="#fb923c" />
        </T.Mesh>
      {/each}
    </T.Group>
  {/if}

  {@render children?.()}
</T.Group>
