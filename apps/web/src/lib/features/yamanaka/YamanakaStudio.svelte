<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import PageHero from '#lib/shared/ui/PageHero.svelte';
  import Model3DDesign from '#lib/features/studio3d/Model3DDesign.svelte';
  import Tools3DSetup from '#lib/features/studio3d/Tools3DSetup.svelte';
  import {
    normalizeClientRenderMode,
    probeClientRenderCapabilities,
    resolveEffectiveClientProfile,
    type ClientRenderCapabilities,
    type ClientRenderMode
  } from '#lib/features/studio3d/renderCapabilities.ts';
  import type { EpisodeSpec } from '#lib/features/studio3d/threlteEpisodeDirector.ts';
  import StoryboardGenerator from './StoryboardGenerator.svelte';
  import AnimeGenerator from './AnimeGenerator.svelte';
  import {
    fetchYamanakaCapabilities,
    type StoryboardPanelItem,
    type YamanakaCapabilitiesResponse
  } from './yamanakaClient.ts';

  type YamanakaTabId = 'model' | 'storyboard' | 'anime' | 'setup';

  const WORKSPACE_TABS: Array<{ id: YamanakaTabId; label: string; summary: string }> = [
    {
      id: 'model',
      label: '2D / 3D Model Generator',
      summary: 'Text-to-3D, Image-to-3D, cel-shaded GLB viewport, and mesh refinement'
    },
    {
      id: 'storyboard',
      label: 'Storyboard Generator',
      summary: 'Compile multi-shot StorySpecV4 panels, camera pacing, and dialogue cues'
    },
    {
      id: 'anime',
      label: '2D Anime Generator',
      summary: 'Interactive Threlte / CPU 2D Canvas preview and headless MP4 video export'
    },
    {
      id: 'setup',
      label: 'Toolchain & Hardware',
      summary: 'Verify local GPU, iGPU, CPU fallback, Blender, and worker readiness'
    }
  ];

  const COMPUTE_CHOICES: Array<{ id: ClientRenderMode; label: string }> = [
    { id: 'auto', label: 'Auto' },
    { id: 'gpu', label: 'Discrete GPU' },
    { id: 'igpu', label: 'Integrated GPU (iGPU)' },
    { id: 'cpu', label: 'CPU Software' }
  ];

  let activeTab = $state<YamanakaTabId>('model');
  let selectedComputeMode = $state<ClientRenderMode>('auto');
  let loadingCapabilities = $state(true);
  let capabilitiesError = $state('');
  let hostCapabilities = $state<YamanakaCapabilitiesResponse | null>(null);
  let clientCapabilities = $state<ClientRenderCapabilities>({
    webgl2: false,
    webgl1: false,
    tier: 'cpu-2d',
    rendererName: 'Detecting client renderer...',
    vendorName: 'Browser',
    recommendedMode: 'cpu',
    dprCap: 1
  });

  let sharedStoryboardSpec = $state<(EpisodeSpec & Record<string, unknown>) | null>(null);
  let tabButtonRefs = $state<Record<string, HTMLButtonElement | undefined>>({});

  const clientProfile = $derived(
    resolveEffectiveClientProfile(selectedComputeMode, clientCapabilities)
  );

  const hostBackendSummary = $derived.by(() => {
    const hw = hostCapabilities?.hardware;
    if (!hw) return 'Probing host compute hardware...';
    if (hw.hasGpu && hw.gpuName) return `${hw.primaryBackend} (${hw.gpuName})`;
    if (hw.hasIgpu && hw.igpuName) return `iGPU (${hw.igpuName})`;
    return `${hw.primaryBackend || 'CPU'} software worker`;
  });

  function selectComputeMode(next: ClientRenderMode): void {
    selectedComputeMode = normalizeClientRenderMode(next);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('konoha_yamanaka_compute_mode', selectedComputeMode);
      } catch (err) {
        console.warn('[YamanakaStudio] Could not persist compute mode:', err);
      }
    }
  }

  function handleTabKeydown(e: KeyboardEvent, idx: number): void {
    const total = WORKSPACE_TABS.length;
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % total;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + total) % total;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = total - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const targetTab = WORKSPACE_TABS[nextIdx];
      activeTab = targetTab.id;
      tabButtonRefs[targetTab.id]?.focus();
    }
  }

  async function loadHostCapabilities(): Promise<void> {
    loadingCapabilities = true;
    capabilitiesError = '';
    try {
      hostCapabilities = await fetchYamanakaCapabilities();
    } catch (err) {
      capabilitiesError = err instanceof Error ? err.message : String(err);
    } finally {
      loadingCapabilities = false;
    }
  }

  function handleStoryboardToAnime(
    spec: EpisodeSpec & Record<string, unknown>,
    _panels: StoryboardPanelItem[]
  ): void {
    sharedStoryboardSpec = spec;
    activeTab = 'anime';
  }

  onMount(() => {
    clientCapabilities = probeClientRenderCapabilities();
    const tabParam = page.url.searchParams.get('tab');
    if (tabParam === 'model' || tabParam === 'storyboard' || tabParam === 'anime' || tabParam === 'setup') {
      activeTab = tabParam;
    }
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('konoha_yamanaka_compute_mode');
        if (saved) selectedComputeMode = normalizeClientRenderMode(saved);
      } catch (err) {
        console.warn('[YamanakaStudio] Could not read saved compute mode:', err);
      }
    }
    loadHostCapabilities();
  });
</script>

<div class="space-y-6 w-full" data-testid="yamanaka-studio-page">
  <PageHero
    title="Yamanaka Creative Studio"
    description="Generate 2D and 3D models, compile multi-shot storyboards, and preview or render 2D anime episodes on discrete GPU, integrated GPU, or CPU software pipelines."
  >
    {#snippet badge()}
      <div class="flex flex-wrap items-center gap-2">
        <span
          data-testid="yamanaka-beta-badge"
          class="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-mono font-extrabold uppercase tracking-wider badge-status badge-status-warning border"
        >
          Beta
        </span>
        <span class="am-well-pill inline-flex items-center px-3 py-1 text-[11px] font-mono font-semibold" style="color: var(--am-ink-2);">
          {clientProfile.label}
        </span>
      </div>
    {/snippet}

    {#snippet stats()}
      <div
        class="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs"
        data-testid="yamanaka-hardware-summary"
        style="color: var(--am-ink-2);"
      >
        <span>
          <strong style="color: var(--am-ink);">Host worker:</strong>
          {loadingCapabilities ? 'Checking...' : hostBackendSummary}
        </span>
        <span>
          <strong style="color: var(--am-ink);">Display engine:</strong>
          {clientCapabilities.rendererName}
        </span>
        {#if hostCapabilities}
          <span>
            <strong style="color: var(--am-ink);">Video export:</strong>
            {hostCapabilities.ffmpeg_available && hostCapabilities.chromium_available
              ? 'Chromium + FFmpeg ready'
              : 'Live preview ready (install Chromium/FFmpeg for MP4 export)'}
          </span>
        {/if}
      </div>
    {/snippet}
  </PageHero>

  <!-- Compute / Rendering Mode Control Strip (GPU, iGPU, CPU Fallback) -->
  <section
    class="glass-card-3d p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
    data-testid="yamanaka-compute-bar"
  >
    <div class="space-y-1 min-w-0">
      <h3 class="text-xs font-extrabold uppercase tracking-wider" style="color: var(--am-ink);">
        Rendering &amp; Compute Pipeline
      </h3>
      <p class="text-xs leading-relaxed" style="color: var(--am-ink-2);">
        {clientProfile.reason}
      </p>
      {#if capabilitiesError}
        <p class="text-xs text-status-danger">
          Host capability probe failed: {capabilitiesError}
          <button type="button" onclick={loadHostCapabilities} class="underline font-bold ml-2 cursor-pointer">
            Retry
          </button>
        </p>
      {/if}
    </div>

    <div
      class="am-well p-1.5 flex flex-wrap items-center gap-1.5 shrink-0"
      role="group"
      aria-label="Select rendering compute mode"
    >
      {#each COMPUTE_CHOICES as choice (choice.id)}
        {@const active = selectedComputeMode === choice.id}
        <button
          type="button"
          aria-pressed={active}
          onclick={() => selectComputeMode(choice.id)}
          data-testid="yamanaka-compute-{choice.id}"
          class="btn-pill min-h-[44px] px-3.5 text-xs font-bold {active ? 'btn-pill-active' : ''}"
        >
          {choice.label}
        </button>
      {/each}
    </div>
  </section>

  <!-- Primary Workspace Tabs -->
  <div
    class="am-well p-1.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-1.5"
    role="tablist"
    aria-label="Yamanaka Generator Workspaces"
    data-testid="yamanaka-workspace-tabs"
  >
    {#each WORKSPACE_TABS as tab, idx (tab.id)}
      {@const isSelected = activeTab === tab.id}
      <button
        bind:this={tabButtonRefs[tab.id]}
        type="button"
        role="tab"
        id="yamanaka-tab-btn-{tab.id}"
        aria-selected={isSelected}
        aria-controls="yamanaka-tabpanel-{tab.id}"
        tabindex={isSelected ? 0 : -1}
        data-testid="yamanaka-tab-{tab.id}"
        onclick={() => { activeTab = tab.id; }}
        onkeydown={(e) => handleTabKeydown(e, idx)}
        class="min-h-[52px] px-4 py-2.5 rounded-[12px] text-left transition-all cursor-pointer border {isSelected ? 'btn-pill-active' : 'border-transparent hover-bg-muted'}"
      >
        <span class="block text-xs font-extrabold leading-tight" style={isSelected ? 'color: #ffffff;' : 'color: var(--am-ink);'}>
          {tab.label}
        </span>
        <span class="block text-[11px] mt-0.5 leading-snug line-clamp-1" style={isSelected ? 'color: rgba(255,255,255,0.88);' : 'color: var(--am-ink-3);'}>
          {tab.summary}
        </span>
      </button>
    {/each}
  </div>

  <!-- Active Workspace Panel -->
  <div
    role="tabpanel"
    id="yamanaka-tabpanel-{activeTab}"
    aria-labelledby="yamanaka-tab-btn-{activeTab}"
    data-testid="yamanaka-active-panel"
    data-active-tab={activeTab}
  >
    {#if activeTab === 'model'}
      <Model3DDesign
        preferredComputeMode={selectedComputeMode}
        renderProfile={selectedComputeMode}
      />
    {:else if activeTab === 'storyboard'}
      <StoryboardGenerator onSendToAnime={handleStoryboardToAnime} />
    {:else if activeTab === 'anime'}
      <AnimeGenerator
        computeMode={selectedComputeMode}
        importedSpec={sharedStoryboardSpec}
        onClearImportedSpec={() => { sharedStoryboardSpec = null; }}
      />
    {:else}
      <Tools3DSetup />
    {/if}
  </div>
</div>
