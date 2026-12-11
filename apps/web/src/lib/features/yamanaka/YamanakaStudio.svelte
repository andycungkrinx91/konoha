<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import type { ClientRenderMode } from '#lib/features/studio3d/renderCapabilities.ts';
  import type { EpisodeSpec } from '#lib/features/studio3d/threlteEpisodeDirector.ts';
  import AnimeGenerator from './AnimeGenerator.svelte';
  import PureScriptStudioCard from './PureScriptStudioCard.svelte';
  import StoryboardGenerator from './StoryboardGenerator.svelte';
  import YamanakaPresetDeck from './YamanakaPresetDeck.svelte';
  import {
    YAMANAKA_PRESET_FALLBACKS,
    fetchYamanakaCapabilities,
    fetchYamanakaPresets,
    type StoryboardPanelItem,
    type YamanakaCapabilitiesResponse,
    type YamanakaPresetConfig
  } from './yamanakaClient.ts';

  type WorkspaceTab = 'storyboard' | 'anime';

  const STUDIO_TABS: ReadonlyArray<{ id: WorkspaceTab; label: string }> = [
    { id: 'storyboard', label: 'Storyboard Generator' },
    { id: 'anime', label: '2D Anime Generator' }
  ];

  let activeTab = $state<WorkspaceTab>('storyboard');
  let advancedOpen = $state(false);
  let selectedComputeMode = $state<ClientRenderMode>('auto');
  let selectedPresetId = $state<YamanakaPresetConfig['id']>('product_shot');

  let presets = $state<readonly YamanakaPresetConfig[]>(YAMANAKA_PRESET_FALLBACKS);
  let presetsSource = $state<'live' | 'fallback'>('fallback');
  let loadingPresets = $state(true);
  let presetLoadError = $state('');

  let capabilities = $state<YamanakaCapabilitiesResponse | null>(null);
  let loadingCaps = $state(false);
  let capsError = $state('');
  let importedSpec = $state<(EpisodeSpec & Record<string, unknown>) | null>(null);

  const computeOptions = $derived<Array<{ id: ClientRenderMode; label: string; badge: string }>>([
    {
      id: 'auto',
      label: capabilities?.hardware
        ? `Auto (${capabilities.hardware.primaryBackend})`
        : 'Auto',
      badge: 'Recommended'
    },
    {
      id: 'igpu',
      label: 'Integrated GPU (iGPU)',
      badge: capabilities?.hardware?.hasIgpu ? 'Detected' : 'Light WebGL'
    },
    {
      id: 'cpu',
      label: 'CPU Software',
      badge: 'Always Available'
    }
  ]);

  function handleSendStoryboardToAnime(
    spec: EpisodeSpec & Record<string, unknown>,
    _panels: StoryboardPanelItem[]
  ): void {
    importedSpec = spec;
    activeTab = 'anime';
  }

  function handleTabKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const idx = STUDIO_TABS.findIndex((item) => item.id === activeTab);
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const next = STUDIO_TABS[(idx + delta + STUDIO_TABS.length) % STUDIO_TABS.length];
    activeTab = next.id;
  }

  function isValidPresetEntry(item: unknown): item is YamanakaPresetConfig {
    if (!item || typeof item !== 'object') return false;
    const candidate = item as Partial<YamanakaPresetConfig>;
    return (
      typeof candidate.id === 'string' &&
      candidate.id.trim().length > 0 &&
      typeof candidate.label === 'string' &&
      candidate.label.trim().length > 0
    );
  }

  async function loadPresets(): Promise<void> {
    loadingPresets = true;
    presetLoadError = '';
    try {
      const res = await fetchYamanakaPresets();
      const validPresets = Array.isArray(res?.presets)
        ? res.presets.filter(isValidPresetEntry)
        : [];
      if (validPresets.length > 0) {
        presets = validPresets;
        presetsSource = 'live';
      } else {
        presets = YAMANAKA_PRESET_FALLBACKS;
        presetsSource = 'fallback';
      }
    } catch (err) {
      presetLoadError = err instanceof Error ? err.message : String(err);
      presets = YAMANAKA_PRESET_FALLBACKS;
      presetsSource = 'fallback';
    } finally {
      loadingPresets = false;
    }
  }

  async function loadCapabilities(): Promise<void> {
    loadingCaps = true;
    capsError = '';
    try {
      capabilities = await fetchYamanakaCapabilities();
    } catch (err) {
      capsError = err instanceof Error ? err.message : String(err);
    } finally {
      loadingCaps = false;
    }
  }

  function setAdvancedOpen(next: boolean): void {
    advancedOpen = next;
    // Defer capability probing until Advanced Settings opens so initial Simple Mode avoids blocking hardware detection.
    if (next && (!capabilities || capsError) && !loadingCaps) {
      void loadCapabilities();
    }
  }

  onMount(() => {
    if (typeof window !== 'undefined') {
      const rawTab = new URLSearchParams(window.location.search).get('tab');
      if (rawTab === 'model') {
        void goto('/3d/maker', { replaceState: true });
        return;
      }
      if (rawTab === 'setup') {
        void goto('/3d/setup', { replaceState: true });
        return;
      }
      if (rawTab === 'anime' || rawTab === 'storyboard') {
        activeTab = rawTab;
        setAdvancedOpen(true);
      }
    }
    void loadPresets();
  });
</script>

<div class="space-y-6 w-full" data-testid="yamanaka-studio-view">
  <!-- Compact Plain-Language Studio Hero -->
  <section class="glass-card-3d p-5 sm:p-6 space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="space-y-1.5 min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <span
            data-testid="yamanaka-beta-badge"
            class="px-2.5 py-0.5 rounded-full text-[11px] font-extrabold uppercase tracking-wider border badge-status badge-status-warning"
          >
            Beta
          </span>
          <span class="am-well-pill px-2.5 py-0.5 text-[11px] font-bold" style="color: var(--am-ink-2);">
            Simple Mode
          </span>
        </div>
        <h1 class="font-display text-2xl sm:text-3xl font-extrabold tracking-tight" style="color: var(--am-ink);">
          Yamanaka 2D &amp; 3D Art Studio
        </h1>
        <p class="text-xs sm:text-sm max-w-2xl leading-relaxed" style="color: var(--am-ink-2);">
          Create pure-script 2D/3D images and cinematic videos with unlocked artistic direction and headless Forma 3D.
        </p>
      </div>

      <a
        href="/3d/maker"
        class="btn-3d min-h-[44px] px-4 py-2 text-xs font-bold inline-flex items-center shrink-0"
      >
        Open 3D Studio
      </a>
    </div>

    {#if presetLoadError}
      <p class="text-[11px] font-medium" style="color: var(--am-ink-3);">
        Using built-in style presets (server presets unavailable: {presetLoadError}).
      </p>
    {/if}
  </section>

  <!-- Pure-Script 4-Mode Creative Engine (2D Image / 2D Video / 3D Image / 3D Video) -->
  <PureScriptStudioCard />

  <!-- Primary 1-2 Click Preset Workflow -->
  <YamanakaPresetDeck
    {presets}
    presetsLoading={loadingPresets}
    {presetsSource}
    bind:selectedPresetId
    computeMode={selectedComputeMode}
    onOpenAdvanced={() => {
      setAdvancedOpen(true);
      activeTab = 'anime';
    }}
    onSendToAnime={handleSendStoryboardToAnime}
  />

  <!-- Collapsed Advanced Settings Drawer -->
  <section class="glass-card-3d p-5 sm:p-6 space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="font-display text-sm sm:text-base font-extrabold tracking-tight" style="color: var(--am-ink);">
          Advanced Settings
        </h2>
        <p class="text-xs" style="color: var(--am-ink-2);">
          Hardware acceleration, manual Storyboard or 2D Anime controls, lighting, FPS, and resolution.
        </p>
      </div>

      <button
        type="button"
        aria-expanded={advancedOpen}
        aria-controls="yamanaka-advanced-drawer"
        data-testid="yamanaka-advanced-toggle"
        onclick={() => setAdvancedOpen(!advancedOpen)}
        class="btn-3d min-h-[44px] px-4 py-2 text-xs font-bold cursor-pointer inline-flex items-center gap-2"
      >
        <span>{advancedOpen ? 'Hide Advanced Settings' : 'Show Advanced Settings'}</span>
        <svg
          class="w-4 h-4 transition-transform {advancedOpen ? 'rotate-180' : ''}"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>
    </div>

    {#if advancedOpen}
      <div id="yamanaka-advanced-drawer" data-testid="yamanaka-advanced-drawer" class="space-y-5 pt-4 border-t" style="border-color: var(--am-line);">
        <!-- Compute & Hardware Mode Selector -->
        <div class="am-well p-4 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-xs font-extrabold uppercase tracking-wider" style="color: var(--am-ink-2);">
              Render Hardware Mode
            </span>
            {#if loadingCaps}
              <span class="text-[11px]" style="color: var(--am-ink-3);">Checking system capabilities...</span>
            {:else if capsError}
              <span class="text-[11px] text-status-danger">{capsError}</span>
            {:else if capabilities}
              <span class="text-[11px] font-mono" style="color: var(--am-ink-3);">
                FFmpeg: {capabilities.ffmpeg_available ? 'ready' : 'unavailable'} · Chromium: {capabilities.chromium_available ? 'ready' : 'unavailable'}
              </span>
            {/if}
          </div>

          <div class="flex flex-wrap gap-2" role="group" aria-label="Render compute mode">
            {#each computeOptions as opt (opt.id)}
              {@const selected = selectedComputeMode === opt.id}
              <button
                type="button"
                onclick={() => { selectedComputeMode = opt.id; }}
                aria-pressed={selected}
                data-testid="yamanaka-compute-{opt.id}"
                class="min-h-[44px] px-3.5 py-2 rounded-[10px] text-xs font-bold border transition-all cursor-pointer flex items-center gap-2 {selected ? 'btn-3d-primary border-transparent' : 'theme-bg-surface'}"
                style={!selected ? 'border-color: var(--am-line-strong); color: var(--am-ink);' : ''}
              >
                <span>{opt.label}</span>
                <span class="text-[10px] font-mono opacity-80">{opt.badge}</span>
              </button>
            {/each}
          </div>
        </div>

        <!-- Detailed 2D Workspaces -->
        <div class="space-y-4">
          <div
            role="tablist"
            aria-label="Yamanaka 2D Studio tools"
            tabindex="0"
            onkeydown={handleTabKeydown}
            class="flex flex-wrap gap-2"
          >
            {#each STUDIO_TABS as tab (tab.id)}
              {@const active = activeTab === tab.id}
              <button
                type="button"
                role="tab"
                id="yamanaka-tab-{tab.id}"
                aria-selected={active}
                aria-controls="yamanaka-panel-{tab.id}"
                data-testid="yamanaka-tab-{tab.id}"
                onclick={() => { activeTab = tab.id; }}
                class="min-h-[44px] px-4 py-2 rounded-[12px] text-xs font-extrabold border transition-all cursor-pointer {active ? 'btn-3d-primary border-transparent' : 'am-well'}"
                style={!active ? 'border-color: var(--am-line-strong); color: var(--am-ink);' : ''}
              >
                {tab.label}
              </button>
            {/each}
          </div>

          {#if activeTab === 'storyboard'}
            <div
              role="tabpanel"
              id="yamanaka-panel-storyboard"
              aria-labelledby="yamanaka-tab-storyboard"
            >
              <StoryboardGenerator
                selectedPreset={selectedPresetId}
                onSendToAnime={handleSendStoryboardToAnime}
              />
            </div>
          {:else}
            <div
              role="tabpanel"
              id="yamanaka-panel-anime"
              aria-labelledby="yamanaka-tab-anime"
            >
              <AnimeGenerator
                computeMode={selectedComputeMode}
                selectedPreset={selectedPresetId}
                importedSpec={importedSpec}
                onClearImportedSpec={() => { importedSpec = null; }}
              />
            </div>
          {/if}
        </div>
      </div>
    {/if}
  </section>
</div>
