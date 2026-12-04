<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { Canvas } from '@threlte/core';
  import ThreeViewportScene from './ThreeViewportScene.svelte';
  import {
    probeClientRenderCapabilities,
    resolveEffectiveClientProfile,
    type ClientRenderCapabilities,
    type ClientRenderMode
  } from './renderCapabilities.ts';
  import {
    CAMERA_ANGLE_PRESETS,
    STUDIO_LIGHT_PRESETS,
    type StudioCameraPresetId,
    type StudioLightingPresetId
  } from './animeStudioShaders.ts';

  let {
    glbUrl = null,
    liveKey = 0,
    height = '500px',
    triangleCount = 0,
    vertexCount = 0,
    isWatertight = true,
    turnaroundMode = false,
    renderProfile = 'auto' as ClientRenderMode
  }: Record<string, any> = $props();

  let loading = $state(false);
  let errorMessage = $state<string | null>(null);
  let parsedTriangles = $state(0);
  let parsedVertices = $state(0);
  let displayTriangles = $derived(Number(triangleCount) > 0 ? Number(triangleCount) : parsedTriangles);
  let displayVertices = $derived(Number(vertexCount) > 0 ? Number(vertexCount) : parsedVertices);
  let wireframe = $state(false);
  let autoRotate = $state(true);
  let celShading = $state(true);
  let inkOutline = $state(true);
  let lightingPreset = $state<StudioLightingPresetId>('anime-cel');
  let cameraPreset = $state<StudioCameraPresetId>('hero');
  let fourViewEnabled = $state(false);
  let resetSeq = $state(0);
  let mounted = $state(false);
  let clientCaps = $state<ClientRenderCapabilities>({
    webgl2: true,
    webgl1: true,
    tier: 'igpu',
    rendererName: 'Detecting renderer',
    vendorName: 'Browser',
    recommendedMode: 'igpu',
    dprCap: 1
  });

  const effectiveProfile = $derived(resolveEffectiveClientProfile(renderProfile, clientCaps));
  const useCpuFallback = $derived(effectiveProfile.effectiveEngine === 'canvas-2d-cpu');

  const TURNAROUND_VIEWS = [
    { key: 'front', label: 'FRONT' },
    { key: 'side', label: 'SIDE' },
    { key: 'back', label: 'BACK' },
    { key: 'top', label: 'TOP' }
  ];

  const CAMERA_PRESET_LIST = Object.values(CAMERA_ANGLE_PRESETS);
  const LIGHTING_PRESET_LIST = Object.values(STUDIO_LIGHT_PRESETS);

  onMount(() => {
    clientCaps = probeClientRenderCapabilities();
    mounted = true;
  });

  let syncedTurnaroundMode = untrack(() => Boolean(turnaroundMode));

  $effect(() => {
    const shouldEnable = Boolean(turnaroundMode);
    if (shouldEnable !== syncedTurnaroundMode) {
      syncedTurnaroundMode = shouldEnable;
      fourViewEnabled = shouldEnable;
    }
  });

  function selectCameraAngle(next: StudioCameraPresetId) {
    fourViewEnabled = false;
    cameraPreset = next;
    resetSeq += 1;
  }

  function resetCamera() {
    cameraPreset = 'hero';
    resetSeq += 1;
  }
</script>

<div
  class="relative w-full rounded-[6px] overflow-hidden border theme-border theme-bg-muted flex flex-col"
  style="height: {height};"
  data-testid="threlte-studio-viewport"
  data-viewport-mode="3d"
  data-cel-shading={celShading ? 'true' : 'false'}
  data-ink-outline={inkOutline ? 'true' : 'false'}
>
  <!-- Top Bar: 3D GLTF Label + Shader & Lighting Controls -->
  <div class="relative z-20 px-2.5 py-2 border-b theme-border theme-bg-surface flex flex-wrap items-center justify-between gap-2">
    <span class="px-2.5 py-1 text-[11px] font-bold rounded-[4px] border theme-border theme-bg-muted theme-text">
      3D GLTF Viewport
    </span>

    <div class="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onclick={() => { celShading = !celShading; }}
        data-testid="viewport-toggle-cel"
        class="px-2 py-1 text-[10.5px] font-bold rounded-[4px] border transition-all cursor-pointer {celShading ? 'bg-status-info-soft border-status-info-soft text-status-info' : 'theme-bg-muted theme-border theme-text-secondary'}"
        title="Toggle 4-Band Anime Cel-Shading (MeshToonMaterial)"
      >
        Cel-Shade
      </button>

      <button
        type="button"
        onclick={() => { inkOutline = !inkOutline; }}
        data-testid="viewport-toggle-outline"
        class="px-2 py-1 text-[10.5px] font-bold rounded-[4px] border transition-all cursor-pointer {inkOutline ? 'bg-status-danger-soft border-status-danger-soft text-status-danger' : 'theme-bg-muted theme-border theme-text-secondary'}"
        title="Toggle Inverted-Hull GLSL Anime Ink Outline Shader"
      >
        Ink Outline
      </button>

      <button
        type="button"
        onclick={() => { fourViewEnabled = !fourViewEnabled; }}
        aria-pressed={fourViewEnabled}
        data-testid="viewport-toggle-4view"
        class="px-2 py-1 text-[10.5px] font-bold rounded-[4px] border transition-all cursor-pointer {fourViewEnabled ? 'bg-action-primary border-action-primary' : 'theme-bg-muted theme-border theme-text-secondary'}"
        title="Toggle 4-View Orthographic Turnaround"
      >
        4-View
      </button>

      <button
        type="button"
        onclick={() => { autoRotate = !autoRotate; }}
        class="px-2 py-1 text-[10.5px] font-bold rounded-[4px] border transition-all cursor-pointer {autoRotate ? 'bg-status-success-soft border-status-success-soft text-status-success' : 'theme-bg-muted theme-border theme-text-secondary'}"
        title="Toggle Turntable Auto-Rotation"
      >
        Rotate
      </button>

      <button
        type="button"
        onclick={() => { wireframe = !wireframe; }}
        class="px-2 py-1 text-[10.5px] font-bold rounded-[4px] border transition-all cursor-pointer {wireframe ? 'bg-status-warning-soft border-status-warning-soft text-status-warning' : 'theme-bg-muted theme-border theme-text-secondary'}"
        title="Toggle Wireframe Overlay"
      >
        Wire
      </button>

      <select
        bind:value={lightingPreset}
        aria-label="Threlte studio lighting preset"
        data-testid="viewport-lighting-select"
        class="px-2 py-1 text-[10.5px] font-bold rounded-[4px] theme-bg-muted theme-text border theme-border cursor-pointer"
      >
        {#each LIGHTING_PRESET_LIST as preset (preset.id)}
          <option value={preset.id}>{preset.label}</option>
        {/each}
      </select>

      <button
        type="button"
        onclick={resetCamera}
        class="px-2 py-1 text-[10.5px] font-bold rounded-[4px] theme-bg-muted theme-text-secondary hover:opacity-80 border theme-border cursor-pointer"
        title="Reset Orbit Camera to Hero Angle"
      >
        Reset
      </button>
    </div>
  </div>

  <!-- Main Stage Body: Pure 3D GLTF Viewport -->
  <div class="relative flex-1 min-h-0 grid grid-cols-1">
    <div class="relative w-full h-full min-h-[240px] cursor-grab active:cursor-grabbing">
      {#if mounted && useCpuFallback}
        <div
          class="w-full h-full flex flex-col items-center justify-center gap-3 p-6 text-center theme-bg-surface theme-text"
          data-testid="viewport-cpu-fallback"
        >
          <svg
            class="w-12 h-12 opacity-60"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
          </svg>
          <div class="space-y-1 max-w-md">
            <p class="text-xs font-bold uppercase tracking-wider text-status-warning">
              {effectiveProfile.label}
            </p>
            <p class="text-xs theme-text-secondary leading-relaxed">
              {effectiveProfile.reason}
            </p>
            {#if glbUrl}
              <p class="text-[11px] font-mono theme-text-muted">
                Mesh ready: {(triangleCount || 0).toLocaleString()} triangles, {(vertexCount || 0).toLocaleString()} vertices
              </p>
            {/if}
          </div>
          {#if glbUrl}
            <a
              href={glbUrl}
              download
              class="px-3 py-1.5 rounded-[5px] text-xs font-bold theme-bg-muted theme-text border theme-border hover:opacity-90"
            >
              Download GLB Mesh
            </a>
          {/if}
        </div>
      {:else if mounted}
        <Canvas dpr={effectiveProfile.dpr}>
          <ThreeViewportScene
            {glbUrl}
            {liveKey}
            {wireframe}
            {autoRotate}
            {celShading}
            {inkOutline}
            {lightingPreset}
            {cameraPreset}
            {fourViewEnabled}
            {resetSeq}
            onLoadingChange={(v) => { loading = v; }}
            onErrorChange={(m) => { errorMessage = m; }}
            onStatsChange={(s) => {
              parsedTriangles = s.triangleCount;
              parsedVertices = s.vertexCount;
            }}
          />
        </Canvas>
      {/if}

      {#if fourViewEnabled}
        <div class="absolute top-2.5 inset-x-3 flex gap-1 z-10 pointer-events-none">
          {#each TURNAROUND_VIEWS as view (view.key)}
            <span class="flex-1 text-center text-[10px] font-bold tracking-widest theme-text theme-bg-surface border theme-border py-0.5 rounded-[3px]">{view.label}</span>
          {/each}
        </div>
      {:else}
        <!-- Smooth Damped Orbit Camera Angle Pills -->
        <div
          class="absolute top-2.5 left-2.5 z-10 flex items-center gap-1 p-1 rounded-[5px] border theme-border"
          style="background: var(--glass-overlay-bg);"
        >
          {#each CAMERA_PRESET_LIST as pose (pose.id)}
            <button
              type="button"
              onclick={() => selectCameraAngle(pose.id)}
              data-testid="viewport-cam-{pose.id}"
              class="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded-[3px] cursor-pointer transition-colors {cameraPreset === pose.id ? 'bg-status-info-soft text-status-info' : 'theme-text-muted hover:opacity-85'}"
            >
              {pose.label}
            </button>
          {/each}
        </div>
      {/if}

      {#if loading}
        <div
          class="absolute inset-0 flex flex-col items-center justify-center z-20"
          style="background: var(--theme-overlay);"
        >
          <div class="w-9 h-9 border-4 border-accent-themed border-t-transparent rounded-full animate-spin"></div>
          <span class="mt-2.5 text-[11px] font-bold text-accent-themed uppercase tracking-widest">Loading Threlte 3D Mesh...</span>
        </div>
      {/if}

      {#if errorMessage}
        <div class="absolute inset-0 flex items-center justify-center bg-status-danger-soft p-5 z-20">
          <p class="text-xs font-bold text-status-danger text-center max-w-md">{errorMessage}</p>
        </div>
      {/if}

      <div
        class="absolute bottom-2.5 left-2.5 flex items-center gap-2 px-2.5 py-1 rounded-[5px] border theme-border z-10 text-[10.5px] font-mono theme-text-secondary"
        style="background: var(--glass-overlay-bg);"
      >
        <span class="font-bold theme-text">{glbUrl ? (isWatertight ? 'Threlte GLTF' : 'Mesh Warning') : 'Threlte 3D'}</span>
        {#if glbUrl}
          <span class="theme-text-muted">|</span>
          <span><strong>{displayTriangles.toLocaleString()}</strong> Δ</span>
          <span class="theme-text-muted">|</span>
          <span><strong>{displayVertices.toLocaleString()}</strong> vtx</span>
        {/if}
      </div>
    </div>
  </div>
</div>
