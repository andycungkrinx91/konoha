<script lang="ts">
  import { onDestroy } from 'svelte';
  import { T, useTask, useThrelte } from '@threlte/core';
  import { OrbitControls, interactivity } from '@threlte/extras';
  import * as THREE from 'three';
  import HokageMonolith from './HokageMonolith.svelte';
  import IslandPlatform from './IslandPlatform.svelte';
  import ChakraSplineArc from './ChakraSplineArc.svelte';
  import NinjaAvatar3D from './NinjaAvatar3D.svelte';
  import SakuraAtmosphere from './SakuraAtmosphere.svelte';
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
    isDark = true,
    onSelectIsland = (() => {}) as (id: IslandId) => void,
    onSelectNode = (() => {}) as (node: any) => void,
    onBackgroundClick = (() => {}) as () => void,
    onFrameSample = (() => {}) as (deltaSec: number, info: any) => void,
    onCameraHeading = (() => {}) as (headingRad: number) => void
  } = $props();

  interactivity({
    onpointermissed: () => {
      onBackgroundClick();
    }
  } as any);
  const { scene, renderer } = useThrelte();

  let cameraRef = $state<THREE.PerspectiveCamera | undefined>(undefined);
  let controlsRef = $state<any>(undefined);

  // Reactive theme atmosphere (twilight sky in Dark Mode, crisp daylight mist sky in Light Mode)
  const prevBackground = scene.background;
  const prevFog = scene.fog;
  $effect(() => {
    scene.background = new THREE.Color(isDark ? '#131b36' : '#dfe8f2');
    scene.fog = new THREE.FogExp2(isDark ? '#17203d' : '#e8eff7', isDark ? 0.00125 : 0.00085);
  });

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

  // Smooth camera flight interpolation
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
  let headingTimer = 0;
  let lastHeading = -999;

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
    if (headingTimer >= 0.25 && cameraRef && controlsRef) {
      headingTimer = 0;
      const dx = controlsRef.target.x - cameraRef.position.x;
      const dz = controlsRef.target.z - cameraRef.position.z;
      const heading = Math.atan2(dx, -dz);
      if (Math.abs(heading - lastHeading) > 0.025) {
        lastHeading = heading;
        onCameraHeading(heading);
      }
    }

    onFrameSample(delta, renderer?.info);
  });

  onDestroy(() => {
    scene.background = prevBackground;
    scene.fog = prevFog;
  });
</script>

<!-- Perspective Camera & Smooth Damped Orbit Controls -->
<T.PerspectiveCamera
  makeDefault
  fov={44}
  near={0.5}
  far={950}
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
    minPolarAngle={0.22}
    target={[CAMERA_PRESETS.overview.target[0], CAMERA_PRESETS.overview.target[1], CAMERA_PRESETS.overview.target[2]]}
    onstart={() => { flying = false; }}
  />
</T.PerspectiveCamera>

<!-- Theme-Adaptive Ambient & Lantern Lighting Rig -->
<T.AmbientLight intensity={isDark ? 0.34 : 0.62} color={isDark ? '#b8c7f2' : '#f8fafc'} />
<T.HemisphereLight args={isDark ? ['#8fb8ff', '#6e3622', 0.92] : ['#f0f6ff', '#cbd5e1', 1.1]} />
<T.DirectionalLight position={[68, 96, 78]} intensity={isDark ? 1.72 : 1.95} color={isDark ? '#ffd09b' : '#fff4e0'} />
<T.DirectionalLight position={[-75, 52, -62]} intensity={0.68} color="#7dd3fc" />
<T.PointLight position={[0, 14, 6]} intensity={isDark ? 1.6 : 0.9} distance={110} decay={1.5} color="#ffa94d" />

<!-- Painted Konohagakure Sky Dome, Drifting Sakura Petals & Golden Fireflies -->
<SakuraAtmosphere {reducedMotion} {lowPower} {isDark} />

<!-- 3D Japanese Sky-Bridges & Catmull-Rom Chakra Energy Arcs -->
{#each SPLINE_ROUTES as route (route.id)}
  <ChakraSplineArc
    {route}
    handoff={handoffByRoute.get(route.id) || null}
    {reducedMotion}
  />
{/each}

<!-- 4 Floating Konohagakure Dojo-Office Islands + Living 2.5D Ninjas -->
{#each ISLAND_DEFINITIONS as island (island.id)}
  {@const islandAgents = agentsByIsland[island.id] || []}
  {@const islandWorking = islandAgents.some((n) => resolveAgentOperationalState(n) === 'working')}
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

    {#each islandAgents as agentNode (agentNode.id)}
      <NinjaAvatar3D
        node={agentNode}
        selected={selectedNodeId === agentNode.id}
        {reducedMotion}
        {onSelectNode}
      />
    {/each}
  </IslandPlatform>
{/each}
