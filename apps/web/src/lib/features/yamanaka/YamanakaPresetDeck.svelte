<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { toast } from '#lib/state/toast.svelte.ts';
  import type { ClientRenderMode } from '#lib/features/studio3d/renderCapabilities.ts';
  import type { EpisodeSpec } from '#lib/features/studio3d/threlteEpisodeDirector.ts';
  import AnimeCanvasFallbackStage from '#lib/features/studio3d/AnimeCanvasFallbackStage.svelte';
  import SourceImageDropzone from './SourceImageDropzone.svelte';
  import {
    YAMANAKA_2D_MODEL_FALLBACKS,
    YAMANAKA_PRESET_FALLBACKS,
    buildPresetQuickPayload,
    derivePanelsFromSpec,
    fetchYamanaka2DModels,
    generateStoryboard,
    normalizeSimpleQuality,
    resolveSimplePresetMeta,
    startAnimeRenderJob,
    type AnimeRenderJobSummary,
    type SimpleQualityMode,
    type StoryboardPanelItem,
    type Yamanaka2DModelOption,
    type YamanakaPresetConfig,
    type YamanakaSourceImage
  } from './yamanakaClient.ts';

  let {
    presets = YAMANAKA_PRESET_FALLBACKS as readonly YamanakaPresetConfig[],
    presetsLoading = false,
    presetsSource = 'fallback' as 'live' | 'fallback',
    selectedPresetId = $bindable<YamanakaPresetConfig['id']>('product_shot'),
    computeMode = 'auto' as ClientRenderMode,
    onOpenAdvanced = () => {},
    onSendToAnime = (_spec: EpisodeSpec & Record<string, unknown>, _panels: StoryboardPanelItem[]) => {}
  }: {
    presets?: readonly YamanakaPresetConfig[];
    presetsLoading?: boolean;
    presetsSource?: 'live' | 'fallback';
    selectedPresetId?: YamanakaPresetConfig['id'];
    computeMode?: ClientRenderMode;
    onOpenAdvanced?: () => void;
    onSendToAnime?: (spec: EpisodeSpec & Record<string, unknown>, panels: StoryboardPanelItem[]) => void;
  } = $props();

  let qualityMode = $state<SimpleQualityMode>('auto');
  let models2d = $state<readonly Yamanaka2DModelOption[]>(YAMANAKA_2D_MODEL_FALLBACKS);
  let selectedModelId = $state<string>(YAMANAKA_2D_MODEL_FALLBACKS[0].id);
  let sourceImages = $state<YamanakaSourceImage[]>([]);
  let prompt = $state(resolveSimplePresetMeta(YAMANAKA_PRESET_FALLBACKS[0]).starterPrompt);
  let promptEditedByUser = $state(false);
  let isGenerating = $state(false);
  let generateError = $state('');
  let quickSpec = $state<(EpisodeSpec & Record<string, unknown>) | null>(null);
  let quickPanels = $state<StoryboardPanelItem[]>([]);
  let lastGeneratedPresetLabel = $state('');

  let isExportingVideo = $state(false);
  let exportError = $state('');
  let exportProgress = $state(0);
  let exportStage = $state('');
  let exportJob = $state<AnimeRenderJobSummary | null>(null);
  let exportStream: EventSource | null = null;

  const activePreset = $derived(
    presets.find((item) => item.id === selectedPresetId) || presets[0] || YAMANAKA_PRESET_FALLBACKS[0]
  );
  const activePresetMeta = $derived(resolveSimplePresetMeta(activePreset));
  const activeModel = $derived(
    models2d.find((m) => m.id === selectedModelId) || models2d[0] || YAMANAKA_2D_MODEL_FALLBACKS[0]
  );

  onMount(async () => {
    try {
      const res = await fetchYamanaka2DModels();
      if (res?.success && Array.isArray(res.models) && res.models.length > 0) {
        models2d = res.models;
        if (res.default_model && res.models.some((m) => m.id === res.default_model)) {
          selectedModelId = res.default_model;
        }
      }
    } catch {
      // Keep built-in local 2D models when offline
    }
  });

  function selectPreset(preset: YamanakaPresetConfig): void {
    selectedPresetId = preset.id;
    generateError = '';
    if (!promptEditedByUser) {
      prompt = resolveSimplePresetMeta(preset).starterPrompt;
    }
  }

  function useStarterIdea(): void {
    prompt = activePresetMeta.starterPrompt;
    promptEditedByUser = false;
    generateError = '';
  }

  function closeExportStream(): void {
    if (exportStream) {
      exportStream.close();
      exportStream = null;
    }
  }

  async function handleQuickGenerate(): Promise<void> {
    if (isGenerating) return;
    const text = prompt.trim() || activePresetMeta.starterPrompt;
    prompt = text;
    isGenerating = true;
    generateError = '';

    try {
      const payload = buildPresetQuickPayload(activePreset, text, qualityMode, computeMode, {
        model: selectedModelId,
        sourceImages
      });
      const res = await generateStoryboard(payload);
      quickSpec = res.spec;
      quickPanels = Array.isArray(res.panels) && res.panels.length > 0
        ? res.panels
        : derivePanelsFromSpec(res.spec);
      lastGeneratedPresetLabel = activePreset.label;
      toast.success(`Generated ${quickPanels.length} scene frames for ${activePreset.label}.`);
    } catch (err) {
      generateError = err instanceof Error ? err.message : String(err);
      toast.error('Could not generate preview: ' + generateError);
    } finally {
      isGenerating = false;
    }
  }

  async function handleExportVideo(): Promise<void> {
    if (isExportingVideo) return;
    const text = prompt.trim() || activePresetMeta.starterPrompt;
    closeExportStream();
    isExportingVideo = true;
    exportError = '';
    exportProgress = 8;
    exportStage = 'Preparing video export...';

    try {
      const payload = buildPresetQuickPayload(activePreset, text, qualityMode, computeMode, {
        model: selectedModelId,
        sourceImages
      });
      const res = await startAnimeRenderJob({
        ...payload,
        ...(quickSpec ? { storySpec: quickSpec } : {})
      });
      exportJob = {
        job_id: res.job_id,
        status: 'running',
        stream_url: res.stream_url,
        video_url: null,
        progress: 10
      };
      if (typeof window !== 'undefined') {
        exportStream = new EventSource(res.stream_url);
        exportStream.onmessage = (ev) => {
          try {
            const data = JSON.parse(ev.data);
            if (!data?.event) return;
            if (typeof data.percent === 'number') {
              exportProgress = Math.max(exportProgress, Math.min(100, Math.round(data.percent)));
            }
            if (data.message || data.phase) {
              exportStage = String(data.message || data.phase);
            }
            if (data.event === 'job_completed') {
              isExportingVideo = false;
              exportProgress = 100;
              exportJob = { ...(exportJob || { job_id: res.job_id }), status: 'completed', video_url: data.video_url || res.video_url, progress: 100 };
              closeExportStream();
              toast.success('Video clip ready to download.');
            } else if (data.event === 'job_failed') {
              isExportingVideo = false;
              exportError = String(data.error || 'Video render failed.');
              closeExportStream();
            }
          } catch (err) {
            isExportingVideo = false;
            exportError = err instanceof Error ? err.message : String(err);
            closeExportStream();
          }
        };
        exportStream.onerror = () => {
          if (exportStream?.readyState !== EventSource.CLOSED) return;
          if (isExportingVideo) {
            isExportingVideo = false;
            exportError = 'Video progress stream closed before completion.';
            closeExportStream();
          }
        };
      }
    } catch (err) {
      isExportingVideo = false;
      exportError = err instanceof Error ? err.message : String(err);
      toast.error('Video export could not start: ' + exportError);
    }
  }

  onDestroy(() => {
    closeExportStream();
  });
</script>

<div class="space-y-6" data-testid="yamanaka-preset-deck">
  <!-- Step 1: Plain-language Visual Preset Cards -->
  <section class="glass-card-3d p-5 sm:p-6 space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 class="font-display text-base sm:text-lg font-extrabold tracking-tight" style="color: var(--am-ink);">
          1. Choose a Style
        </h2>
        <p class="text-xs" style="color: var(--am-ink-2);">
          Start with a ready-made visual mood. No setup or technical tuning required.
        </p>
      </div>
      {#if presetsLoading}
        <span class="text-[11px] font-medium" style="color: var(--am-ink-3);">Loading presets...</span>
      {:else if presetsSource === 'live'}
        <span class="am-well-pill px-2.5 py-1 text-[11px] font-semibold" style="color: var(--am-ink-2);">
          {presets.length} styles ready
        </span>
      {/if}
    </div>

    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3" data-testid="yamanaka-preset-grid">
      {#each presets as preset (preset.id)}
        {@const meta = resolveSimplePresetMeta(preset)}
        {@const selected = selectedPresetId === preset.id}
        <button
          type="button"
          onclick={() => selectPreset(preset)}
          aria-pressed={selected}
          data-testid="yamanaka-preset-{preset.id}"
          class="text-left p-4 rounded-[16px] border transition-all cursor-pointer flex flex-col justify-between gap-3 min-h-[126px] {selected ? 'ring-2' : 'am-well hover:opacity-95'}"
          style={selected
            ? 'border-color: var(--theme-focus); background: color-mix(in srgb, var(--theme-focus) 10%, var(--am-surface)); box-shadow: 0 8px 20px color-mix(in srgb, var(--theme-focus) 18%, transparent);'
            : 'border-color: var(--am-line-strong);'}
        >
          <div class="flex items-start justify-between gap-2">
            <div
              class="w-9 h-9 rounded-[10px] flex items-center justify-center shrink-0"
              style="background: color-mix(in srgb, var(--theme-focus) {selected ? '22%' : '12%'}, transparent); color: var(--theme-focus);"
            >
              {#if preset.id === 'product_shot'}
                <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10" />
                </svg>
              {:else if preset.id === 'character'}
                <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M12 12a4 4 0 100-8 4 4 0 000 8zm0 2c-4.418 0-8 2.239-8 5v1h16v-1c0-2.761-3.582-5-8-5z" />
                </svg>
              {:else if preset.id === 'room'}
                <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M3 10.5L12 4l9 6.5V20a1 1 0 01-1 1H4a1 1 0 01-1-1v-9.5z" />
                  <path stroke-linecap="round" stroke-linejoin="round" d="M9 21v-7h6v7" />
                </svg>
              {:else if preset.id === 'logo_3d'}
                <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M12 3l8 6-8 12L4 9l8-6z" />
                </svg>
              {:else}
                <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V7a1 1 0 011-1zm6 3.5v5l4.5-2.5L10 9.5z" />
                </svg>
              {/if}
            </div>
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold border" style="border-color: var(--am-line-strong); color: var(--am-ink-2);">
              {meta.tag}
            </span>
          </div>

          <div class="space-y-1">
            <h3 class="font-display text-sm font-extrabold" style="color: var(--am-ink);">
              {preset.label}
            </h3>
            <p class="text-xs leading-snug" style="color: var(--am-ink-2);">
              {meta.summary}
            </p>
          </div>
        </button>
      {/each}
    </div>
  </section>

  <!-- Step 2: Single Prompt + Auto/High Quality Toggle + Generate -->
  <section class="glass-card-3d p-5 sm:p-6 space-y-4">
    <form
      class="space-y-4"
      onsubmit={(e) => {
        e.preventDefault();
        handleQuickGenerate();
      }}
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <label for="yamanaka-quick-prompt" class="font-display text-base sm:text-lg font-extrabold tracking-tight" style="color: var(--am-ink);">
          2. Describe What to Create
        </label>
        <div class="flex items-center gap-2 text-xs">
          <button
            type="button"
            onclick={useStarterIdea}
            class="underline font-bold cursor-pointer"
            style="color: var(--theme-focus);"
          >
            Use starter idea
          </button>
          {#if prompt.trim()}
            <button
              type="button"
              onclick={() => { prompt = ''; promptEditedByUser = true; }}
              class="font-semibold cursor-pointer"
              style="color: var(--am-ink-3);"
            >
              Clear
            </button>
          {/if}
        </div>
      </div>

      <textarea
        id="yamanaka-quick-prompt"
        rows="3"
        bind:value={prompt}
        oninput={() => { promptEditedByUser = true; }}
        placeholder={activePresetMeta.starterPrompt}
        data-testid="yamanaka-quick-prompt"
        class="input-theme w-full px-3.5 py-3 text-sm leading-relaxed"
      ></textarea>

      <!-- Multi-Image Source / Product Upload (up to 20 photos) -->
      <SourceImageDropzone bind:images={sourceImages} maxImages={20} />

      <!-- 2D Model Selector -->
      <div class="am-well p-3.5 rounded-[12px] space-y-2" data-testid="yamanaka-2d-model-selector">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <label for="yamanaka-2d-model-select" class="text-xs font-extrabold" style="color: var(--am-ink);">
            2D Generation Model
          </label>
          <span class="text-[11px] font-mono" style="color: var(--am-ink-3);">
            {activeModel.provider} · {activeModel.status === 'ready' ? 'Ready' : 'Needs API Key (auto-fallback to Built-in)'}
          </span>
        </div>
        <select
          id="yamanaka-2d-model-select"
          bind:value={selectedModelId}
          data-testid="yamanaka-2d-model-select"
          class="input-theme w-full px-3 py-2 text-xs font-semibold"
        >
          {#each models2d as model (model.id)}
            <option value={model.id}>
              {model.label} ({model.status === 'ready' ? 'Ready' : 'Needs Config'})
            </option>
          {/each}
        </select>
        <p class="text-[11px]" style="color: var(--am-ink-3);">
          {activeModel.description}
        </p>
      </div>

      {#if generateError}
        <div role="alert" class="p-3 rounded-[12px] border badge-status badge-status-danger text-xs font-semibold">
          {generateError}
        </div>
      {/if}

      <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Output quality" data-testid="yamanaka-quality-toggle">
          <span class="text-xs font-bold mr-1" style="color: var(--am-ink-2);">Quality:</span>
          <button
            type="button"
            aria-pressed={qualityMode === 'auto'}
            onclick={() => { qualityMode = normalizeSimpleQuality('auto'); }}
            data-testid="yamanaka-quality-auto"
            class="min-h-[44px] px-3.5 py-2 rounded-[10px] text-xs font-bold border transition-all cursor-pointer {qualityMode === 'auto' ? 'btn-3d-primary border-transparent' : 'am-well'}"
            style={qualityMode !== 'auto' ? 'border-color: var(--am-line-strong); color: var(--am-ink);' : ''}
          >
            Auto
          </button>
          <button
            type="button"
            aria-pressed={qualityMode === 'high'}
            onclick={() => { qualityMode = normalizeSimpleQuality('high'); }}
            data-testid="yamanaka-quality-high"
            class="min-h-[44px] px-3.5 py-2 rounded-[10px] text-xs font-bold border transition-all cursor-pointer {qualityMode === 'high' ? 'btn-3d-primary border-transparent' : 'am-well'}"
            style={qualityMode !== 'high' ? 'border-color: var(--am-line-strong); color: var(--am-ink);' : ''}
          >
            High Quality
          </button>
        </div>

        <div class="flex flex-wrap items-center gap-2.5">
          {#if activePreset.defaultMode === '3d'}
            <a
              href="/3d/maker"
              class="min-h-[44px] px-3.5 py-2 rounded-[10px] text-xs font-bold border inline-flex items-center"
              style="border-color: var(--am-line-strong); color: var(--am-ink-2);"
            >
              Open 3D Builder
            </a>
          {/if}
          <button
            type="submit"
            disabled={isGenerating}
            data-testid="yamanaka-quick-generate-btn"
            class="btn-3d-primary min-h-[44px] px-6 py-2.5 text-sm font-extrabold cursor-pointer disabled:opacity-60"
          >
            {isGenerating ? 'Creating Preview...' : 'Generate'}
          </button>
        </div>
      </div>
    </form>
  </section>

  <!-- Instant Visual Result Preview (plain language) -->
  {#if quickSpec && quickPanels.length > 0}
    <section class="glass-card-3d p-5 sm:p-6 space-y-4" data-testid="yamanaka-quick-result">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 class="font-display text-base sm:text-lg font-extrabold tracking-tight" style="color: var(--am-ink);">
            {quickSpec.title || `${lastGeneratedPresetLabel} Preview`}
          </h3>
          <p class="text-xs" style="color: var(--am-ink-2);">
            {quickPanels.length} scene frames generated with the {lastGeneratedPresetLabel} style ({qualityMode === 'high' ? 'High Quality' : 'Auto'}).
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onclick={handleExportVideo}
            disabled={isExportingVideo}
            data-testid="yamanaka-quick-export-btn"
            class="btn-3d min-h-[44px] px-4 py-2 text-xs font-bold cursor-pointer disabled:opacity-60"
          >
            {isExportingVideo ? `Creating Video (${exportProgress}%)...` : 'Create Video Clip'}
          </button>
          <button
            type="button"
            onclick={() => { onSendToAnime(quickSpec!, quickPanels); onOpenAdvanced(); }}
            class="btn-3d min-h-[44px] px-3.5 py-2 text-xs font-bold cursor-pointer"
          >
            Refine Shots
          </button>
        </div>
      </div>

      {#if isExportingVideo}
        <div class="am-well p-3 space-y-1.5 text-xs" role="status">
          <div class="flex items-center justify-between font-semibold" style="color: var(--am-ink);">
            <span>{exportStage || 'Creating your video clip...'}</span>
            <span>{exportProgress}%</span>
          </div>
          <div class="w-full h-1.5 rounded-full overflow-hidden" style="background: var(--am-line-strong);">
            <div class="h-full transition-all duration-300" style="width: {exportProgress}%; background: var(--theme-4gradient);"></div>
          </div>
        </div>
      {/if}

      {#if exportError}
        <div role="alert" class="p-3 rounded-[10px] border badge-status badge-status-danger text-xs font-semibold">
          {exportError}
        </div>
      {/if}

      {#if exportJob?.status === 'completed' && exportJob.video_url}
        <div class="am-well p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span class="font-bold" style="color: var(--am-ink);">Your video clip is ready.</span>
          <a href={exportJob.video_url} download="{exportJob.job_id}.mp4" class="btn-3d-primary min-h-[40px] px-4 py-2 text-xs font-extrabold inline-flex items-center">
            Download Video
          </a>
        </div>
      {/if}

      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {#each quickPanels.slice(0, Math.max(4, sourceImages.length)) as panel, idx (panel.shotId)}
          {@const midFrame = Math.round((panel.startFrame + panel.endFrame) / 2)}
          <article class="am-well p-3 space-y-2 min-w-0">
            <div class="aspect-video w-full rounded-[10px] overflow-hidden border" style="border-color: var(--am-line-strong);">
              <AnimeCanvasFallbackStage
                spec={quickSpec}
                playing={false}
                frameIndex={midFrame}
                shotIndex={idx}
                shotName={panel.name}
                presetId={selectedPresetId}
                compact={true}
                letterbox={false}
                width="100%"
                height="100%"
              />
            </div>
            <p class="text-xs font-bold truncate" style="color: var(--am-ink);">
              Scene {idx + 1}: {panel.name}
            </p>
          </article>
        {/each}
      </div>
    </section>
  {/if}
</div>
