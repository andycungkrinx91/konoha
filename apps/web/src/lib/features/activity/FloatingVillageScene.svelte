<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T, useTask, useThrelte } from '@threlte/core';
  import { OrbitControls, interactivity } from '@threlte/extras';
  import * as THREE from 'three';
  import HokageMonolith from './HokageMonolith.svelte';
  import IslandPlatform from './IslandPlatform.svelte';
  import ChakraSplineArc from './ChakraSplineArc.svelte';
  import NinjaAvatar3D from './NinjaAvatar3D.svelte';
  import {
    CAMERA_PRESETS,
    ISLAND_DEFINITIONS,
    SPLINE_ROUTES,
    resolveAgentOperationalState,
    resolveIslandForAgent,
    type AgentOperationalState,
    type CameraPose,
    type IslandHandoffActivity,
    type IslandId
  } from './islandLayout.ts';

  let {
    agentNodes = [] as any[],
    handoffs = [] as IslandHandoffActivity[],
    selectedNodeId = 'agent:sannin',
    selectedIslandId = null as IslandId | null,
    cameraPose = CAMERA_PRESETS.overview as CameraPose,
    cameraFlightSeq = 0,
    reducedMotion = false,
    lowPower = false,
    onSelectIsland = (() => {}) as (id: IslandId) => void,
    onSelectNode = (() => {}) as (node: any) => void,
    onBackgroundClick = (() => {}) as () => void,
    onFrameSample = (() => {}) as (deltaSec: number, info: any) => void,
    onCameraHeading = (() => {}) as (headingRad: number) => void
  } = $props();

  interactivity();
  const { scene, renderer } = useThrelte();

  let cameraRef = $state<THREE.PerspectiveCamera | undefined>(undefined);
  let controlsRef = $state<any>(undefined);

  // Cosmic Night-Sky Void & Atmospheric Depth Fog
  const prevBackground = scene.background;
  const prevFog = scene.fog;
  scene.background = new THREE.Color('#05070e');
  scene.fog = new THREE.FogExp2('#05070e', 0.0028);

  // Procedural Cosmic Starfield (single Points draw call)
  const STAR_COUNT = 520;
  const starGeo = new THREE.BufferGeometry();
  const starPos = new Float32Array(STAR_COUNT * 3);
  for (let i = 0; i < STAR_COUNT; i += 1) {
    const theta = ((i * 137.508) % 360) * (Math.PI / 180);
    const u = ((i * 0.6180339887) % 1) * 1.65 - 0.65;
    const radius = 195 + (i % 9) * 18;
    const sinPhi = Math.sqrt(Math.max(0, 1 - u * u));
    starPos[i * 3] = Math.cos(theta) * sinPhi * radius;
    starPos[i * 3 + 1] = u * radius * 0.85 + 22;
    starPos[i * 3 + 2] = Math.sin(theta) * sinPhi * radius;
  }
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const starMat = new THREE.PointsMaterial({
    color: '#cbd5e1',
    size: 1.45,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.72,
    depthWrite: false
  });

  // Group live agents by their division island
  const agentsByIsland = $derived.by(() => {
    const grouped: Record<IslandId, any[]> = {
      command: [],
      engineering: [],
      intel: [],
      security: []
    };
    for (const node of agentNodes) {
      if (!node || node.type !== 'agent') continue;
      const isl = resolveIslandForAgent(node.key || node.id, node.island || node.squad);
      grouped[isl].push(node);
    }
    return grouped;
  });

  const handoffByRoute = $derived(
    new Map(handoffs.map((h) => [h.routeId, h]))
  );

  const villageState = $derived.by<AgentOperationalState>(() => {
    let hasWaiting = false;
    let hasWorking = false;
    for (const node of agentNodes) {
      const st = resolveAgentOperationalState(node);
      if (st === 'needs_look') return 'needs_look';
      if (st === 'waiting_for_user') hasWaiting = true;
      if (st === 'working') hasWorking = true;
    }
    if (hasWaiting) return 'waiting_for_user';
    if (hasWorking) return 'working';
    return 'standby';
  });

  // Camera flight interpolation state
  let flying = false;
  let lastSeq = -1;
  const desiredPos = new THREE.Vector3(
    CAMERA_PRESETS.overview.position[0],
    CAMERA_PRESETS.overview.position[1],
    CAMERA_PRESETS.overview.position[2]
  );
  const desiredTarget = new THREE.Vector3(
    CAMERA_PRESETS.overview.target[0],
    CAMERA_PRESETS.overview.target[1],
    CAMERA_PRESETS.overview.target[2]
  );
  let starRotY = $state(0);
  let headingTimer = 0;

  $effect(() => {
    if (cameraFlightSeq === lastSeq) return;
    lastSeq = cameraFlightSeq;
    desiredPos.set(cameraPose.position[0], cameraPose.position[1], cameraPose.position[2]);
    desiredTarget.set(cameraPose.target[0], cameraPose.target[1], cameraPose.target[2]);
    if (reducedMotion && cameraRef && controlsRef) {
      cameraRef.position.copy(desiredPos);
      controlsRef.target.copy(desiredTarget);
      controlsRef.update();
      flying = false;
    } else {
      flying = true;
    }
  });

  useTask((delta) => {
    const dt = Math.min(0.05, delta);
    if (!reducedMotion) {
      starRotY += dt * 0.009;
    }

    if (flying && cameraRef && controlsRef) {
      const alpha = 1 - Math.exp(-5.4 * dt);
      cameraRef.position.lerp(desiredPos, alpha);
      controlsRef.target.lerp(desiredTarget, alpha);
      controlsRef.update();
      if (
        cameraRef.position.distanceTo(desiredPos) < 0.25 &&
        controlsRef.target.distanceTo(desiredTarget) < 0.25
      ) {
        flying = false;
      }
    }

    headingTimer += dt;
    if (headingTimer >= 0.12 && cameraRef && controlsRef) {
      headingTimer = 0;
      const dx = controlsRef.target.x - cameraRef.position.x;
      const dz = controlsRef.target.z - cameraRef.position.z;
      onCameraHeading(Math.atan2(dx, -dz));
    }

    onFrameSample(delta, renderer?.info);
  });

  onDestroy(() => {
    scene.background = prevBackground;
    scene.fog = prevFog;
    starGeo.dispose();
    starMat.dispose();
  });
</script>

<!-- Perspective Camera & Smooth Damped Orbit Controls -->
<T.PerspectiveCamera
  makeDefault
  fov={44}
  near={0.5}
  far={900}
  position={[CAMERA_PRESETS.overview.position[0], CAMERA_PRESETS.overview.position[1], CAMERA_PRESETS.overview.position[2]]}
  bind:ref={cameraRef}
>
  <OrbitControls
    bind:ref={controlsRef}
    enableDamping={!reducedMotion}
    dampingFactor={0.08}
    minDistance={16}
    maxDistance={230}
    maxPolarAngle={Math.PI * 0.48}
    target={[CAMERA_PRESETS.overview.target[0], CAMERA_PRESETS.overview.target[1], CAMERA_PRESETS.overview.target[2]]}
    onstart={() => { flying = false; }}
  />
</T.PerspectiveCamera>

<!-- Cosmic Night Lighting Rig -->
<T.HemisphereLight args={['#93c5fd', '#080d1a', 0.95]} />
<T.DirectionalLight position={[48, 86, 62]} intensity={1.35} color="#e0f2fe" />
<T.DirectionalLight position={[-68, 42, -52]} intensity={0.68} color="#c084fc" />
{#if !lowPower}
  <T.PointLight position={[0, 14, 0]} intensity={2.4} distance={95} decay={1.6} color="#38bdf8" />
{/if}

<!-- Cosmic Starfield Dome & Subtle Equatorial Depth Ring -->
<T.Points geometry={starGeo} material={starMat} rotation.y={starRotY} />
<T.Mesh position={[0, -24, 0]} rotation.x={-Math.PI / 2}>
  <T.RingGeometry args={[72, 73.2, 72]} />
  <T.MeshBasicMaterial color="#1e3a5f" transparent opacity={0.28} side={THREE.DoubleSide} />
</T.Mesh>

<!-- Invisible Cosmic Background Click Catcher (returns camera to Overview) -->
<T.Mesh
  position={[0, -28, 0]}
  rotation.x={-Math.PI / 2}
  onclick={() => onBackgroundClick()}
>
  <T.PlaneGeometry args={[520, 520]} />
  <T.MeshBasicMaterial transparent opacity={0} depthWrite={false} />
</T.Mesh>

<!-- Glowing 3D Catmull-Rom Chakra Spline Arcs Between Command Center & Outer Islands -->
{#each SPLINE_ROUTES as route (route.id)}
  <ChakraSplineArc
    {route}
    handoff={handoffByRoute.get(route.id) || null}
    {reducedMotion}
  />
{/each}

<!-- 4 Floating Konoha Division Islands & Living 2.5D Ninja Avatars -->
{#each ISLAND_DEFINITIONS as island (island.id)}
  {@const members = agentsByIsland[island.id] || []}
  {@const islandWorking = members.some((n) => resolveAgentOperationalState(n) === 'working')}
  <IslandPlatform
    {island}
    selected={selectedIslandId === island.id}
    hasWorking={islandWorking}
    {reducedMotion}
    {onSelectIsland}
  >
    {#if island.id === 'command'}
      <HokageMonolith
        {villageState}
        {reducedMotion}
        onSelectCommand={() => onSelectIsland('command')}
      />
    {/if}

    {#each members as node (node.id)}
      <NinjaAvatar3D
        {node}
        selected={selectedNodeId === node.id}
        {reducedMotion}
        {onSelectNode}
      />
    {/each}
  </IslandPlatform>
{/each}
