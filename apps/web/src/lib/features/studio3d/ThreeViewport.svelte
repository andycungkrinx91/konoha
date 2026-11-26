<script lang="ts">
  import { onMount } from 'svelte';
  import { Canvas } from '@threlte/core';
  import { NINJA_ROSTER } from '#lib/shared/ui/ninjaRoster.ts';
  import ThrelteNinja2DStage from '#lib/shared/ui/ThrelteNinja2DStage.svelte';
  import ThreeViewportScene from './ThreeViewportScene.svelte';

  let {
    glbUrl = null,
    liveKey = 0,
    height = '500px',
    triangleCount = 0,
    vertexCount = 0,
    isWatertight = true,
    turnaroundMode = false
  }: Record<string, any> = $props();

  let loading = $state(false);
  let errorMessage = $state<string | null>(null);
  let wireframe = $state(false);
  let autoRotate = $state(false);
  let lightingPreset = $state('studio');
  let fourViewEnabled = $state(false);
  let anime2DPreview = $state(false);
  let selectedAnimeNinjaId = $state('01_sannin');
  let resetSeq = $state(0);
  let mounted = $state(false);

  onMount(() => {
    mounted = true;
  });

  const selectedAnimeNinja = $derived(
    NINJA_ROSTER.find((n) => n.id === selectedAnimeNinjaId) || NINJA_ROSTER[0]
  );

  const TURNAROUND_VIEWS = [
    { key: 'front', label: 'FRONT' },
    { key: 'side', label: 'SIDE' },
    { key: 'back', label: 'BACK' },
    { key: 'top', label: 'TOP' }
  ];

  $effect(() => {
    const shouldEnable = Boolean(turnaroundMode);
    if (shouldEnable !== fourViewEnabled) {
      fourViewEnabled = shouldEnable;
    }
  });

  function resetCamera() {
    resetSeq += 1;
  }
</script>

<div
  class="relative w-full rounded-[5px] overflow-hidden border"
  style="height: {height}; border-color: var(--color-border); background-color: #0f172a;"
  data-testid="threlte-studio-viewport"
>
  {#if anime2DPreview}
    <div class="w-full h-full flex flex-col">
      <div class="flex-1 min-h-0">
        <ThrelteNinja2DStage ninja={selectedAnimeNinja} mode="combat" height="100%" showControls={true} />
      </div>
      <div class="p-2 border-t flex flex-wrap items-center justify-center gap-1.5 bg-slate-900/90" style="border-color: var(--color-border);">
        {#each NINJA_ROSTER as n (n.id)}
          <button
            type="button"
            onclick={() => { selectedAnimeNinjaId = n.id; }}
            class="px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer {selectedAnimeNinjaId === n.id ? 'bg-action-primary text-white' : 'bg-slate-800 text-slate-300'}"
          >
            {n.name}
          </button>
        {/each}
      </div>
    </div>
  {:else if mounted}
    <div class="w-full h-full cursor-grab active:cursor-grabbing">
      <Canvas>
        <ThreeViewportScene
          {glbUrl}
          {liveKey}
          {wireframe}
          {autoRotate}
          {lightingPreset}
          {fourViewEnabled}
          {resetSeq}
          onLoadingChange={(v) => { loading = v; }}
          onErrorChange={(m) => { errorMessage = m; }}
        />
      </Canvas>
    </div>
  {/if}

  {#if loading && !anime2DPreview}
    <div class="absolute inset-0 flex flex-col items-center justify-center bg-black/60 backdrop-blur-xs z-20">
      <div class="w-10 h-10 border-4 border-accent-themed border-t-transparent rounded-full animate-spin"></div>
      <span class="mt-3 text-xs font-bold text-accent-themed uppercase tracking-widest">Hot-Reloading Threlte Viewport...</span>
    </div>
  {/if}

  {#if errorMessage && !anime2DPreview}
    <div class="absolute inset-0 flex items-center justify-center bg-red-950/70 p-6 z-20">
      <div class="text-center max-w-md">
        <p class="text-xs font-bold text-status-danger">{errorMessage}</p>
      </div>
    </div>
  {/if}

  <!-- Top-Right Controls Toolbar -->
  <div class="absolute top-3 right-3 flex items-center gap-2 bg-slate-900/80 backdrop-blur-md p-1.5 rounded-[5px] border border-slate-700/60 z-10 shadow-lg">
    <button
      type="button"
      onclick={() => { anime2DPreview = !anime2DPreview; }}
      class="px-2 py-1 text-[11px] font-bold rounded transition-all cursor-pointer {anime2DPreview ? 'bg-action-primary text-surface-contrast font-bold' : 'text-muted-themed hover:text-foreground-themed bg-surface-muted'}"
      title="Switch between Threlte 3D GLB mesh and Threlte 2D Anime Ninja Stage"
      data-testid="viewport-toggle-2d-anime"
    >
      2D Anime
    </button>

    {#if !anime2DPreview}
      <button
        type="button"
        onclick={() => { fourViewEnabled = !fourViewEnabled; }}
        class="px-2 py-1 text-[11px] font-bold rounded transition-all cursor-pointer {fourViewEnabled ? 'bg-action-primary text-surface-contrast font-bold' : 'text-muted-themed hover:text-foreground-themed bg-surface-muted'}"
        title="Toggle 4-View Orthographic Turnaround (Front / Side / Back / Top)"
      >
        4-View
      </button>

      <button
        type="button"
        onclick={() => { autoRotate = !autoRotate; }}
        class="px-2 py-1 text-[11px] font-bold rounded transition-all cursor-pointer {autoRotate ? 'bg-action-primary text-surface-contrast font-bold' : 'text-muted-themed hover:text-foreground-themed bg-surface-muted'}"
        title="Toggle Turntable Auto-Rotation"
      >
        Rotate
      </button>

      <button
        type="button"
        onclick={() => { wireframe = !wireframe; }}
        class="px-2 py-1 text-[11px] font-bold rounded transition-all cursor-pointer {wireframe ? 'bg-action-primary text-surface-contrast font-bold' : 'text-muted-themed hover:text-foreground-themed bg-surface-muted'}"
        title="Toggle Mesh Wireframe Mode"
      >
        Wireframe
      </button>

      <select
        bind:value={lightingPreset}
        class="px-2 py-1 text-[11px] font-bold rounded bg-slate-800 text-slate-300 border border-slate-700 cursor-pointer focus:outline-hidden"
      >
        <option value="studio">Studio</option>
        <option value="sunset">Sunset</option>
        <option value="cyberpunk">Cyberpunk</option>
      </select>

      <button
        type="button"
        onclick={resetCamera}
        class="px-2 py-1 text-[11px] font-bold rounded bg-slate-800 text-slate-300 hover:text-white transition-all cursor-pointer"
        title="Reset Viewport Camera"
      >
        Reset
      </button>
    {/if}
  </div>

  {#if fourViewEnabled && !anime2DPreview}
    <div class="absolute top-3 left-3 right-44 flex gap-1 z-10 pointer-events-none">
      {#each TURNAROUND_VIEWS as view}
        <span class="flex-1 text-center text-[10px] font-bold tracking-widest text-foreground-themed bg-surface-tint backdrop-blur-xs py-0.5 rounded-[3px]">{view.label}</span>
      {/each}
    </div>
  {/if}

  {#if !anime2DPreview}
    <div class="absolute bottom-3 left-3 flex items-center gap-2 bg-slate-900/85 backdrop-blur-md px-3 py-1.5 rounded-[5px] border border-slate-700/60 z-10 text-[11px] font-mono text-slate-300">
      <div class="flex items-center gap-1.5">
        <span class="w-2 h-2 rounded-full {isWatertight ? 'bg-status-success animate-pulse' : 'bg-status-warning'}"></span>
        <span class="font-bold">{isWatertight ? 'Threlte Manifold' : 'Mesh Warning'}</span>
      </div>
      <span class="text-muted-themed">|</span>
      <span><strong>{(triangleCount || 0).toLocaleString()}</strong> Δ tris</span>
      <span class="text-muted-themed">|</span>
      <span><strong>{(vertexCount || 0).toLocaleString()}</strong> vertices</span>
    </div>
  {/if}
</div>
