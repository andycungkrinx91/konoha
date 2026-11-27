<script lang="ts">
  import { onMount } from 'svelte';
  import { Canvas } from '@threlte/core';
  import * as THREE from 'three';
  import FloatingVillageScene from './FloatingVillageScene.svelte';
  import ActivityTopBar, { type ActivityViewMode } from './ActivityTopBar.svelte';
  import ActivityGlassHud from './ActivityGlassHud.svelte';
  import RadarMinimap from './RadarMinimap.svelte';
  import TeamQuickJumpBar from './TeamQuickJumpBar.svelte';
  import AgentActivityInspector from './AgentActivityInspector.svelte';
  import SpiderCanvas from './SpiderCanvas.svelte';
  import { themeState } from '#lib/state/themeState.svelte.ts';
  import {
    CAMERA_PRESETS,
    computeAgentFocusCamera,
    deriveActiveHandoffs,
    deriveOperationsSummary,
    resolveAgentWorldPosition,
    resolveIslandForAgent,
    type CameraPose,
    type CameraPresetId,
    type IslandId
  } from './islandLayout.ts';
  import type { ActivityStreamStatus } from './liveActivityStream.ts';
  import type { BrowserPerfMetrics, ServerPerfMetrics } from './activityTelemetryStore.svelte.ts';
  import {
    probeClientRenderCapabilities,
    resolveEffectiveClientProfile,
    type ClientRenderCapabilities,
    type ClientRenderMode
  } from '#lib/features/studio3d/renderCapabilities.ts';

  function portalToBody(node: HTMLElement, active: boolean) {
    let parentPlaceholder: Comment | null = null;
    function apply(shouldPortal: boolean) {
      if (typeof document === 'undefined' || !document.body) return;
      if (shouldPortal && node.parentNode !== document.body) {
        parentPlaceholder = document.createComment('konoha-3d-portal');
        node.parentNode?.insertBefore(parentPlaceholder, node);
        document.body.appendChild(node);
      } else if (!shouldPortal && parentPlaceholder?.parentNode) {
        parentPlaceholder.parentNode.insertBefore(node, parentPlaceholder);
        parentPlaceholder.remove();
        parentPlaceholder = null;
      }
    }
    apply(active);
    return {
      update(nextActive: boolean) {
        apply(nextActive);
      },
      destroy() {
        if (parentPlaceholder?.parentNode) {
          parentPlaceholder.remove();
        }
        if (node.parentNode === document.body) {
          node.remove();
        }
      }
    };
  }

  let {
    snapshot = null,
    visibleNodes = [] as any[],
    visibleEdges = [] as any[],
    spiderLegs = [] as any[],
    selectedNodeId = 'agent:sannin',
    selectedNode = null as any,
    streamStatus = 'connecting' as ActivityStreamStatus,
    viewMode = '3d' as ActivityViewMode,
    isFullScreen = false,
    reducedMotion = false,
    lastUpdated = null as Date | null,
    browserMetrics,
    serverMetrics,
    villageTime = 0,
    villageMotionMode = 'auto',
    spiderFlipped = false,
    spiderScaleVal = 1,
    spiderFlipAngleVal = 0,
    activeDash = null,
    dashTrail = [],
    screenShake = { x: 0, y: 0, active: false },
    tokenParticles = [],
    tokenCallouts = [],
    landingDustPuffs = [],
    zoomLevel = 1,
    panX = 0,
    panY = 0,
    isPanning = false,
    formatRelativeTime = (ts: any) => String(ts || ''),
    onChangeViewMode = (() => {}) as (mode: ActivityViewMode) => void,
    onToggleFullScreen = (() => {}) as () => void,
    onSelectNode = (() => {}) as (node: any, e?: any) => void,
    onRefresh = (() => {}) as () => void,
    onFrameSample = (() => {}) as (deltaSec: number, info: any, maxDpr: number) => void,
    onTriggerSpiderFlip = (() => {}) as (e?: any) => void,
    onWheel = (() => {}) as (e: any) => void,
    onPointerDown = (() => {}) as (e: any) => void,
    onPointerMove = (() => {}) as (e: any) => void,
    onPointerUp = (() => {}) as (e: any) => void,
    onEngine2dChange = (() => {}) as (active: boolean) => void
  }: Record<string, any> = $props();

  let mounted = $state(false);
  let renderMode = $state<ClientRenderMode>('auto');
  let contextLost = $state(false);
  let canvasHostEl = $state<HTMLDivElement | null>(null);
  let clientCaps = $state<ClientRenderCapabilities>({
    webgl2: true,
    webgl1: true,
    tier: 'igpu',
    rendererName: 'Detecting renderer',
    vendorName: 'Browser',
    recommendedMode: 'igpu',
    dprCap: 1.5
  });

  let activePreset = $state<CameraPresetId>('overview');
  let selectedIslandId = $state<IslandId | null>(null);
  let cameraPose = $state<CameraPose>(CAMERA_PRESETS.overview);
  let cameraFlightSeq = $state(0);
  let cameraHeadingRad = $state(0);
  let inspectorOpen = $state(false);

  const effectiveProfile = $derived(resolveEffectiveClientProfile(renderMode, clientCaps));
  const use2dFallback = $derived(
    contextLost || effectiveProfile.effectiveEngine === 'canvas-2d-cpu'
  );
  const lowPower = $derived(effectiveProfile.effectiveEngine === 'threlte-igpu' || reducedMotion);
  // Keep canvas DPR lean and stable per profile (avoids WebGL buffer reallocations & over-shading)
  const effectiveDpr = $derived(lowPower ? 0.85 : Math.min(1.25, effectiveProfile.dpr || 1));

  $effect(() => {
    onEngine2dChange(Boolean(!mounted || use2dFallback));
  });

  const agentNodes = $derived(
    visibleNodes.filter((n: any) => n && n.type === 'agent')
  );
  const operations = $derived(deriveOperationsSummary(snapshot, agentNodes));
  const handoffs = $derived(deriveActiveHandoffs(snapshot, agentNodes));

  function focusOverview() {
    activePreset = 'overview';
    selectedIslandId = null;
    inspectorOpen = false;
    cameraPose = CAMERA_PRESETS.overview;
    cameraFlightSeq += 1;
  }

  function focusIsland(id: IslandId) {
    activePreset = id;
    selectedIslandId = id;
    cameraPose = CAMERA_PRESETS[id];
    cameraFlightSeq += 1;
    const leadAgent = agentNodes.find(
      (n: any) => resolveIslandForAgent(n.key || n.id, n.island || n.squad) === id
    );
    if (leadAgent) {
      onSelectNode(leadAgent);
      inspectorOpen = true;
    }
  }

  function handleSelectNode3D(node: any) {
    onSelectNode(node);
    inspectorOpen = true;
    if (node?.type === 'agent') {
      const isl = resolveIslandForAgent(node.key || node.id, node.island || node.squad);
      activePreset = isl;
      selectedIslandId = isl;
      const worldPos = resolveAgentWorldPosition(node.key || node.id, node.island || node.squad);
      cameraPose = computeAgentFocusCamera(worldPos);
      cameraFlightSeq += 1;
    }
  }

  onMount(() => {
    clientCaps = probeClientRenderCapabilities();
    mounted = true;
    const host = canvasHostEl;
    if (!host) return;
    const onLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
    };
    const onRestored = () => {
      contextLost = false;
    };
    host.addEventListener('webglcontextlost', onLost, true);
    host.addEventListener('webglcontextrestored', onRestored, true);
    return () => {
      host.removeEventListener('webglcontextlost', onLost, true);
      host.removeEventListener('webglcontextrestored', onRestored, true);
    };
  });

  const isDark = $derived(themeState.currentMode === 'dark');
</script>

<div
  use:portalToBody={isFullScreen}
  class={isFullScreen
    ? 'fixed inset-0 z-[200] w-[100vw] h-[100dvh] overflow-clip select-none'
    : 'relative w-full h-[680px] rounded-[12px] border overflow-hidden select-none'}
  style="background: var(--am-canvas, var(--color-bg)); border-color: var(--color-border); color: var(--color-text);"
  data-testid="floating-village-stage"
  data-render-engine={use2dFallback ? 'canvas-2d-cpu' : effectiveProfile.effectiveEngine}
  data-camera-preset={activePreset}
  data-fullscreen={isFullScreen ? 'true' : 'false'}
  data-theme-mode={themeState.currentMode}
>
  <!-- 3D Floating-Island Stage (with automatic CPU/WebGL-lost 2D Village fallback) -->
  <div bind:this={canvasHostEl} class="absolute inset-0 w-full h-full">
    {#if mounted && !use2dFallback}
      <Canvas dpr={effectiveDpr} toneMapping={THREE.ACESFilmicToneMapping}>
        <FloatingVillageScene
          {agentNodes}
          {handoffs}
          {selectedNodeId}
          {selectedIslandId}
          {cameraPose}
          {cameraFlightSeq}
          {reducedMotion}
          {lowPower}
          {isDark}
          onSelectIsland={focusIsland}
          onSelectNode={handleSelectNode3D}
          onBackgroundClick={focusOverview}
          onFrameSample={(dt, info) => onFrameSample(dt, info, effectiveProfile.dpr)}
          onCameraHeading={(rad) => { cameraHeadingRad = rad; }}
        />
      </Canvas>
    {:else}
      <div
        class="w-full h-full flex items-center justify-center"
        data-testid="floating-village-2d-fallback"
      >
        <SpiderCanvas
          isModal={isFullScreen}
          fillParent={true}
          nightMode={isDark}
          {visibleNodes}
          {visibleEdges}
          {spiderLegs}
          {selectedNodeId}
          {reducedMotion}
          {zoomLevel}
          {panX}
          {panY}
          {isPanning}
          {spiderFlipped}
          {villageTime}
          {villageMotionMode}
          {spiderScaleVal}
          {spiderFlipAngleVal}
          {activeDash}
          {dashTrail}
          {screenShake}
          {tokenParticles}
          {tokenCallouts}
          {landingDustPuffs}
          {onWheel}
          {onPointerDown}
          {onPointerMove}
          {onPointerUp}
          onSelectNode={handleSelectNode3D}
          onGroundClick={focusOverview}
          {onTriggerSpiderFlip}
        />
      </div>
    {/if}
  </div>

  <!-- Theme-Adaptive Subtle Vignette -->
  <div
    aria-hidden="true"
    class="pointer-events-none absolute inset-0 z-10"
    style={isDark
      ? 'background: radial-gradient(ellipse 78% 74% at 50% 48%, rgba(5, 7, 14, 0) 48%, rgba(3, 5, 11, 0.72) 100%);'
      : 'background: radial-gradient(ellipse 80% 76% at 50% 48%, transparent 56%, color-mix(in srgb, var(--am-ink, #1f2733) 10%, transparent) 100%);'}
  ></div>

  <!-- Top Status & Navigation Bar -->
  <div class="pointer-events-none absolute top-3 inset-x-3 z-20">
    <ActivityTopBar
      {viewMode}
      {streamStatus}
      {operations}
      {renderMode}
      renderProfile={effectiveProfile}
      {isFullScreen}
      {onChangeViewMode}
      onChangeRenderMode={(m) => { renderMode = m; contextLost = false; }}
      {onToggleFullScreen}
      {onRefresh}
    />
  </div>

  <!-- Left Operations & Performance Glass HUD -->
  <div class="pointer-events-none absolute top-[68px] left-3 z-20 hidden md:block">
    <ActivityGlassHud
      {operations}
      {browserMetrics}
      {serverMetrics}
      engineLabel={effectiveProfile.label}
    />
  </div>

  <!-- Top-Right Circular Radar Minimap -->
  <div class="pointer-events-none absolute top-[68px] right-3 z-20 hidden sm:block">
    <RadarMinimap
      {agentNodes}
      {selectedIslandId}
      {cameraHeadingRad}
      onSelectIsland={focusIsland}
      onResetOverview={focusOverview}
    />
  </div>

  <!-- Right-Side Slide-In Detail Inspector Drawer (on ninja/island click) -->
  {#if inspectorOpen && selectedNode}
    <div
      class="pointer-events-auto absolute top-[68px] right-3 bottom-[84px] z-30 w-[330px] max-w-[calc(100vw-24px)] rounded-[12px] border overflow-hidden shadow-2xl flex flex-col"
      style="background: var(--am-surface, var(--color-surface)); border-color: color-mix(in srgb, var(--theme-grad-1) 36%, var(--color-border)); color: var(--color-text);"
      data-testid="floating-detail-card"
    >
      <div class="px-3.5 py-2 border-b flex items-center justify-between" style="border-color: var(--color-border); background: var(--am-well-bg, var(--color-bg));">
        <span class="text-[11px] font-black uppercase tracking-wider" style="color: var(--theme-focus);">
          Ninja Dossier
        </span>
        <button
          type="button"
          onclick={focusOverview}
          class="px-2 py-0.5 rounded-[5px] border text-[10.5px] font-bold cursor-pointer"
          style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text);"
          data-testid="floating-detail-close"
        >
          Overview
        </button>
      </div>
      <div class="flex-1 overflow-y-auto">
        <AgentActivityInspector
          {selectedNode}
          recentCalls={snapshot?.recent_calls || []}
          tasks={snapshot?.tasks || []}
          {lastUpdated}
          {reducedMotion}
          {formatRelativeTime}
        />
      </div>
    </div>
  {/if}

  <!-- Bottom Division Quick-Jump Bar -->
  <div class="pointer-events-none absolute bottom-3 inset-x-3 z-20 flex justify-center">
    <TeamQuickJumpBar
      {agentNodes}
      {activePreset}
      onSelectIsland={focusIsland}
      onSelectOverview={focusOverview}
    />
  </div>
</div>
