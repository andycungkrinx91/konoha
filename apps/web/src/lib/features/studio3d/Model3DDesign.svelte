<script lang="ts">
  import { onMount } from 'svelte';
  import { getErrorMessage } from '#lib/api.ts';
  import { apiRequest } from '#lib/shared/api/index.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import TokenCostCard from './TokenCostCard.svelte';
  import GenerateParamsCard from './GenerateParamsCard.svelte';
  import RecentAssetsCard from './RecentAssetsCard.svelte';
  import RefinePanel from './RefinePanel.svelte';
  import SynthesisModal from './SynthesisModal.svelte';
  import Studio3DNav from './Studio3DNav.svelte';
  import ThreeViewport from './ThreeViewport.svelte';
  import type { ClientRenderMode } from './renderCapabilities.ts';
  import { createInitialPipelineState, reducePipelineEvent } from './pipelineState.ts';
  import { extractPartNamesFromSpec } from './refineSuggestions.ts';
  import {
    STUDIO_3D_MODEL_STORAGE_KEY,
    resolveSubmittedModel,
    syncCatalogSelection,
    validateCustomModelSelection,
    type NineRouterHealthStatus,
    type StudioModelEntry
  } from './modelSelectionGuard.ts';

  interface CatalogOption {
    id: string;
    label: string;
    [key: string]: any;
  }

  interface QualityLevelOption {
    id: string;
    targetPolycount: number;
    [key: string]: any;
  }

  let {
    preferredComputeMode = null as ClientRenderMode | null,
    renderProfile = 'auto' as ClientRenderMode
  }: {
    preferredComputeMode?: ClientRenderMode | null;
    renderProfile?: ClientRenderMode;
  } = $props();

  // Telemetry State
  let telemetryPeriod = $state('today'); // 'today' | '24h' | '7d' | '30d' | '60d' | 'all'
  let telemetry = $state({ total_requests: 0, total_input_tokens: 0, total_output_tokens: 0, total_tokens: 0, est_cost_usd: 0.0 });
  let loadingTelemetry = $state(false);

  // Models Catalog
  let modelsCatalog = $state<StudioModelEntry[]>([]);
  let nineRouterStatus = $state<NineRouterHealthStatus | null>(null);
  let selectedModel = $state('');

  // Generation Form State
  let prompt = $state('Cyberpunk quantum mainframe server terminal with glowing holographic rings');
  let negativePrompt = $state('low poly, distorted, non-manifold, roblox, flat shading');
  let archetype = $state('auto');
  let profile = $state('production_pbr');
  let qualityPreset = $state('normal');
  let requestedComputeMode = $state('auto');
  let imagePath = $state<string | null>(null);
  let sourceMode = $state('text_to_3d');
  let imagePreviewUrl = $state<string | null>(null);
  let imageFileName = $state('');
  let isUploadingImage = $state(false);
  let targetPolycount = $state(12000);
  let textureResolution = $state(2048);
  let enablePbr = $state(true);
  let isGenerating = $state(false);

  // Output Size State (Preview & Inspection Render)
  let outputSize = $state({ width: 1024, height: 576, aspect_ratio: '16:9', orientation: 'landscape', long_edge: 1024, source: 'preset' });
  let outputSizeWarning = $state<string | null>(null);
  let resolvedArchetype = $state<string | null>(null);
  let archetypeMode = $state<string | null>(null);
  let catalogError = $state('');
  let assetsError = $state('');

  // Live Job & Modal State
  let modalOpen = $state(false);
  let synthesisProgress = $state(0);
  let synthesisError = $state<string | null>(null);
  let progressInterval: ReturnType<typeof setInterval> | null = null;

  let currentJobId = $state<string | null>(null);
  let currentAssetId = $state<string | null>(null);
  let currentGlbUrl = $state<string | null>(null);
  let pendingLiveGlbUrl: string | null = null;
  let liveKey = $state(0);
  let currentStep = $state(0);
  let activeTool = $state('');
  let activeNarrative = $state('');
  let pipelineState = $state(createInitialPipelineState());
  let eventSource = $state<EventSource | null>(null);
  let turnaroundRequested = $state(false);

  const TURNAROUND_PROMPT_PATTERN = /\b(turnaround|orthographic|front view|side view|back view|top view|reference sheet|model sheet)\b/i;

  // Geometry metrics
  let triangleCount = $state(0);
  let vertexCount = $state(0);
  let isWatertight = $state(true);
  let currentPartNames = $state<string[]>([]);

  // Recent Assets List (Infinite Scroll)
  let recentAssets = $state<Record<string, any>[]>([]);
  let loadingAssets = $state(false);
  let assetsPage = $state(1);
  let assetsTotal = $state(0);
  const ASSET_PAGE_SIZE = 12;

  let hasMoreAssets = $derived(recentAssets.length < assetsTotal);

  let archetypes = $state<CatalogOption[]>([]);
  let profiles = $state<CatalogOption[]>([]);
  let computeModes = $state<CatalogOption[]>([]);
  let qualityLevels = $state<QualityLevelOption[]>([]);

  const COMPUTE_MODE_LABELS = {
    auto: 'Auto (GPU, iGPU, or CPU Fallback)',
    gpu: 'Discrete GPU (Automatic CPU Fallback)',
    igpu: 'Integrated GPU (iGPU Low-Power + CPU Fallback)',
    cpu: 'CPU Software Engine'
  };

  $effect(() => {
    if (preferredComputeMode && ['auto', 'gpu', 'igpu', 'cpu'].includes(preferredComputeMode)) {
      requestedComputeMode = preferredComputeMode;
    }
  });

  const PROFILE_LABELS = {
    production_pbr: 'Production PBR (Dielectric + Metallic + Micro-Bevel)',
    realistic: 'Photorealistic Physical (Subsurface + Transmission)',
    premium_stylized: 'Premium Stylized (Vibrant Clearcoat)',
    stylized: 'Stylized Surface Shading',
    draft: 'Rapid Engineering Draft'
  };

  const STAGE_WEIGHTS = {
    job_started: 0,
    stage_started: 5,
    llm_synthesis_attempt: 10,
    llm_synthesis_complete: 35,
    base_mesh_ready: 40,
    inspect: 95,
    job_completed: 100,
    job_failed: 100
  };

  function humanizeCatalogId(id: string): string {
    return String(id || '')
      .split(/[-_]/)
      .filter(Boolean)
      .map((word) => (word.length <= 2 ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)))
      .join(' ');
  }

  function toOptions(ids: string[] | undefined, labelMap: Record<string, string> = {}): CatalogOption[] {
    return (ids || []).map((id) => ({ id, label: labelMap[id] || humanizeCatalogId(id) }));
  }

  const TIME_PERIODS = [
    { id: 'today', label: 'Today' },
    { id: '24h', label: '24h' },
    { id: '7d', label: '7d' },
    { id: '30d', label: '30d' },
    { id: '60d', label: '60d' },
    { id: 'all', label: 'All' }
  ];

  function startProgressCreep() {
    stopProgressCreep();
    progressInterval = setInterval(() => {
      if (isGenerating && synthesisProgress < 95) {
        synthesisProgress = Math.min(95, synthesisProgress + 1);
      }
    }, 1000);
  }

  function stopProgressCreep() {
    if (progressInterval) {
      clearInterval(progressInterval);
      progressInterval = null;
    }
  }

  async function loadTelemetry(period: string) {
    telemetryPeriod = period;
    loadingTelemetry = true;
    try {
      const data = await apiRequest(`/api/v1/3d/telemetry?period=${period}`);
      telemetry = data;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[3D telemetry] Failed to load telemetry:', err);
      toast.error('3D telemetry failed to load: ' + msg);
    } finally {
      loadingTelemetry = false;
    }
  }

  async function loadModels() {
    catalogError = '';
    try {
      const data = await apiRequest('/api/v1/3d/setup/models');
      const synced = syncCatalogSelection(data, {
        currentSelected: selectedModel,
        storage: typeof window !== 'undefined' ? localStorage : null,
        storageKey: STUDIO_3D_MODEL_STORAGE_KEY
      });
      nineRouterStatus = synced.nineRouterStatus;
      modelsCatalog = synced.models;
      selectedModel = synced.selectedModel;
      const catalogs = data.catalogs;
      if (!catalogs || typeof catalogs !== 'object') {
        throw new Error('3D setup endpoint returned incomplete catalog metadata.');
      }
      archetypes = toOptions(catalogs.archetypes);
      profiles = toOptions(catalogs.profiles, PROFILE_LABELS);
      computeModes = toOptions(catalogs.compute_modes, COMPUTE_MODE_LABELS);
      qualityLevels = Array.isArray(catalogs.quality_levels) ? catalogs.quality_levels : [];
      syncCatalogDefaults();
    } catch (err) {
      if (
        selectedModel &&
        !validateCustomModelSelection(selectedModel, nineRouterStatus, modelsCatalog).ok
      ) {
        selectedModel = '';
      }
      catalogError = err instanceof Error ? err.message : String(err);
      console.error('[3D catalog] Failed to load models/catalog:', err);
      toast.error('Failed to load 3D catalog: ' + catalogError);
    }
  }

  function syncCatalogDefaults() {
    if (!archetypes.some((a) => a.id === archetype)) {
      archetype = archetypes.find((a) => a.id === 'auto')?.id || archetypes[0]?.id || '';
    }
    if (!profiles.some((p) => p.id === profile)) {
      profile = profiles[0]?.id || '';
    }
    if (!computeModes.some((c) => c.id === requestedComputeMode)) {
      requestedComputeMode = computeModes.find((c) => c.id === 'auto')?.id || computeModes[0]?.id || 'auto';
    }
    const level = qualityLevels.find((entry) => entry.id === qualityPreset) || qualityLevels[0];
    if (level) {
      qualityPreset = level.id;
      targetPolycount = level.targetPolycount;
    }
  }

  async function loadRecentAssets(page = 1, append = false) {
    loadingAssets = true;
    assetsError = '';
    try {
      const target = Math.max(1, Number(page) || 1);
      const data = await apiRequest(`/api/v1/3d/assets?limit=${ASSET_PAGE_SIZE}&offset=${(target - 1) * ASSET_PAGE_SIZE}`);
      const fetched = data.assets || [];
      assetsTotal = Number(data.total) || (append ? recentAssets.length + fetched.length : fetched.length);
      recentAssets = append ? [...recentAssets, ...fetched] : fetched;
      assetsPage = target;
    } catch (err) {
      assetsError = err instanceof Error ? err.message : String(err);
      console.error('[3D assets] Failed to load recent assets:', err);
      toast.error('Failed to load 3D assets: ' + assetsError);
    } finally {
      loadingAssets = false;
    }
  }

  function handleLoadMoreAssets() {
    if (loadingAssets || !hasMoreAssets) return;
    loadRecentAssets(assetsPage + 1, true);
  }

  function selectAsset(asset: Record<string, any>) {
    if (!asset || !asset.asset_id) return;
    // Reset stale state so a previous failure cannot bleed into the new preview.
    synthesisError = null;
    currentAssetId = asset.asset_id;
    currentGlbUrl = `/api/v1/3d/assets/${asset.asset_id}/download/glb`;
    triangleCount = asset.triangle_count || 0;
    vertexCount = asset.vertex_count || 0;
    isWatertight = Boolean(asset.is_watertight_manifold);
    resolvedArchetype = asset.domain_archetype || null;
    currentPartNames = extractPartNamesFromSpec(asset.spec_json || asset.spec || asset.dsl_payload_json);
    liveKey = Date.now();
    modalOpen = true;
  }

  function handleRefinedAsset(asset: Record<string, any>) {
    loadRecentAssets(1, false);
    loadTelemetry(telemetryPeriod);
    if (asset && asset.asset_id) selectAsset(asset);
  }

  async function handleImageUpload(event: Event) {
    const input = event.target instanceof HTMLInputElement ? event.target : null;
    const file = input?.files?.[0];
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      toast.error('Unsupported image type. Use PNG, JPEG, or WebP.');
      if (input) input.value = '';
      return;
    }
    isUploadingImage = true;
    try {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
        reader.onerror = () => reject(new Error('Could not read the selected file'));
        reader.readAsDataURL(file);
      });
      const res = await apiRequest('/api/v1/3d/upload-image', {
        method: 'POST',
        body: JSON.stringify({
          data_base64: dataBase64,
          filename: file.name,
          output_size: outputSize
        })
      });
      imagePath = res.image_path;
      imagePreviewUrl = URL.createObjectURL(file);
      imageFileName = file.name;
      sourceMode = 'image_to_3d';
      toast.success('Reference image uploaded');
    } catch (err: unknown) {
      toast.error('Upload failed: ' + getErrorMessage(err, String(err)));
      imagePath = null;
      imagePreviewUrl = null;
      imageFileName = '';
    } finally {
      isUploadingImage = false;
      if (input) input.value = '';
    }
  }

  function clearImage() {
    if (imagePreviewUrl) URL.revokeObjectURL(imagePreviewUrl);
    imagePath = null;
    imagePreviewUrl = null;
    imageFileName = '';
    if (sourceMode === 'image_to_3d') sourceMode = 'text_to_3d';
  }

  async function startGeneration() {
    if (isGenerating) return;
    if (sourceMode === 'image_to_3d' && !imagePath) {
      toast.error('Upload a reference image before generating from an image.');
      return;
    }
    if (sourceMode === 'text_to_3d' && !prompt.trim()) {
      toast.error('Describe the model you want to generate.');
      return;
    }

    isGenerating = true;
    modalOpen = true;
    synthesisProgress = 0;
    synthesisError = null;
    currentStep = 0;
    activeTool = 'yamanaka.langgraph.init';
    triangleCount = 0;
    vertexCount = 0;
    currentPartNames = [];
    pipelineState = createInitialPipelineState();
    activeNarrative = pipelineState.narrative;
    turnaroundRequested = TURNAROUND_PROMPT_PATTERN.test(prompt);

    startProgressCreep();

    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }

    try {
      const res = await apiRequest('/api/v1/3d/generate', {
        method: 'POST',
        body: JSON.stringify({
          prompt: prompt.trim(),
          negative_prompt: negativePrompt.trim(),
          archetype,
          profile,
          quality_preset: qualityPreset,
          requested_compute_mode: requestedComputeMode,
          model: resolveSubmittedModel(selectedModel, nineRouterStatus, modelsCatalog),
          target_polycount: Number(targetPolycount),
          texture_resolution: Number(textureResolution),
          output_size: outputSize,
          enable_pbr: enablePbr,
          source_mode: imagePath ? 'image_to_3d' : sourceMode,
          image_path: imagePath || null
        })
      });

      if (res.output_size) {
        outputSize = { ...outputSize, ...res.output_size };
      }
      if (res.output_size_warning !== undefined) {
        outputSizeWarning = res.output_size_warning;
      }

      currentJobId = res.job_id;
      pendingLiveGlbUrl = res.live_glb_url;
      currentGlbUrl = null;

      connectJobStream(res.stream_url);
    } catch (err: unknown) {
      isGenerating = false;
      stopProgressCreep();
      const msg = getErrorMessage(err, String(err));
      synthesisError = msg;
      toast.error('Failed to start generation: ' + msg);
    }
  }

  function connectJobStream(streamUrl: string) {
    if (typeof window === 'undefined') return;
    const es = new EventSource(streamUrl);
    eventSource = es;

    es.onmessage = (event: MessageEvent) => {
      try {
        const payload = JSON.parse(event.data);
        if (!payload || !payload.event) return;

        if (payload.resolved_archetype || payload.archetype) {
          resolvedArchetype = payload.resolved_archetype || payload.archetype;
        }
        if (payload.archetype_mode || payload.mode) {
          archetypeMode = payload.archetype_mode || payload.mode;
        }

        pipelineState = reducePipelineEvent(pipelineState, payload);

        if (payload.event === 'forma_stage_fallback') {
          activeNarrative = pipelineState.narrative;
        } else if (payload.event === 'base_mesh_ready') {
          currentStep = Math.max(1, currentStep);
          activeNarrative = pipelineState.narrative;
          synthesisProgress = Math.max(synthesisProgress, STAGE_WEIGHTS.base_mesh_ready);
          if (Number(payload.triangle_count) > 0) triangleCount = Number(payload.triangle_count);
          if (Number(payload.vertex_count) > 0) vertexCount = Number(payload.vertex_count);
          if (pendingLiveGlbUrl) {
            currentGlbUrl = pendingLiveGlbUrl;
          }
          liveKey = Date.now();
        } else if (payload.event === 'llm_synthesis_attempt') {
          activeNarrative = `Synthesizing with ${payload.model} (attempt ${payload.attempt}/${payload.total_targets})...`;
          synthesisProgress = Math.max(synthesisProgress, STAGE_WEIGHTS.llm_synthesis_attempt);
        } else if (payload.event === 'llm_synthesis_progress') {
          activeNarrative = `LLM ${payload.model || ''} streaming scene specification (${payload.contentLength || 0} chars)...`;
        } else if (payload.event === 'llm_synthesis_complete') {
          activeNarrative = `LLM synthesized ${payload.nodes || 0} scene nodes with ${payload.model || 'configured model'}.`;
          synthesisProgress = Math.max(synthesisProgress, STAGE_WEIGHTS.llm_synthesis_complete);
        } else if (payload.event === 'llm_synthesis_error' || payload.event === 'llm_synthesis_invalid') {
          activeNarrative = `Model ${payload.model || 'LLM'} failed (${payload.reason || 'invalid response'}); trying next target...`;
        } else if (payload.event === 'blender_agent_action') {
          currentStep = payload.step_number || 1;
          activeTool = payload.tool_used || '';
          activeNarrative = `${payload.step_name || payload.tool_used} finished in ${payload.elapsed_ms || 0} ms`;
          const stepWeight = Math.min(94, 40 + 10 * currentStep);
          synthesisProgress = Math.max(synthesisProgress, stepWeight);
          if (!currentGlbUrl && pendingLiveGlbUrl) {
            currentGlbUrl = pendingLiveGlbUrl;
          }
          liveKey = Date.now();
        } else if (payload.event === 'inspect') {
          activeNarrative = 'Inspecting mesh geometry and silhouette coverage...';
          synthesisProgress = Math.max(synthesisProgress, STAGE_WEIGHTS.inspect);
        } else if (payload.event === 'job_completed') {
          stopProgressCreep();
          synthesisProgress = 100;
          isGenerating = false;
          currentAssetId = payload.asset_id;
          if (Number(payload.triangle_count) > 0) triangleCount = Number(payload.triangle_count);
          if (Number(payload.vertex_count) > 0) vertexCount = Number(payload.vertex_count);
          if (Array.isArray(payload.part_names) && payload.part_names.length > 0) {
            currentPartNames = payload.part_names.map(String);
          }
          currentGlbUrl = `/api/v1/3d/assets/${payload.asset_id}/download/glb`;
          pendingLiveGlbUrl = null;
          liveKey = Date.now();
          closeJobStream();
          toast.success('3D Model synthesized and promoted successfully!');
          loadTelemetry(telemetryPeriod);
          loadRecentAssets(1, false);
        } else if (payload.event === 'job_failed') {
          haltJobStream(payload.error || 'Generation halted by workflow.', `Generation halted: ${payload.error}`);
        }
      } catch (err) {
        const msg = `Malformed 3D progress stream event: ${err instanceof Error ? err.message : String(err)}`;
        console.error('[3D SSE]', err);
        haltJobStream(msg);
      }
    };

    es.onerror = () => {
      if (es.readyState !== EventSource.CLOSED) {
        console.warn('[3D SSE] Live synthesis stream disconnected; waiting for browser retry');
        return;
      }
      console.error('[3D SSE] Live synthesis stream closed permanently');
      haltJobStream('3D synthesis stream closed unexpectedly.');
    };
  }

  function closeJobStream() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
  }

  function haltJobStream(errorMessage: string, toastMessage = errorMessage) {
    stopProgressCreep();
    isGenerating = false;
    synthesisError = errorMessage;
    closeJobStream();
    toast.error(toastMessage);
  }

  onMount(() => {
    loadTelemetry('today');
    loadModels();
    loadRecentAssets(1, false);
    return () => {
      stopProgressCreep();
      if (eventSource) eventSource.close();
    };
  });
</script>

<div class="space-y-6 w-full">
  <Studio3DNav active="maker" />
  {#if catalogError}
    <div role="alert" class="p-4 rounded-2xl border badge-status badge-status-danger text-xs font-semibold flex items-center justify-between gap-3">
      <span>3D catalog failed to load: {catalogError}</span>
      <button type="button" onclick={loadModels} class="underline font-bold cursor-pointer">Retry</button>
    </div>
  {/if}
  <!-- 1. Top Real Token & Cost Telemetry (full width) -->
  <TokenCostCard
    telemetry={telemetry}
    period={telemetryPeriod}
    periods={TIME_PERIODS}
    loading={loadingTelemetry}
    onSelectPeriod={loadTelemetry}
  />

  <!-- 2. Generative Parameters (full width) -->
  <GenerateParamsCard
    {modelsCatalog}
    {nineRouterStatus}
    bind:selectedModel
    bind:prompt
    bind:sourceMode
    {imagePath}
    {imagePreviewUrl}
    {imageFileName}
    {isUploadingImage}
    bind:targetPolycount
    bind:textureResolution
    bind:outputSize
    {outputSizeWarning}
    {resolvedArchetype}
    {archetypeMode}
    bind:enablePbr
    bind:archetype
    bind:profile
    bind:qualityPreset
    {qualityLevels}
    {archetypes}
    {profiles}
    bind:requestedComputeMode
    {computeModes}
    {isGenerating}
    onUploadImage={handleImageUpload}
    onClearImage={clearImage}
    onGenerate={startGeneration}
  />

  <!-- Interactive 3D GLTF Stage (Cel-Shaded 3D & Ink Outlines) -->
  <section
    class="glass-card-3d p-4 rounded-[6px] border space-y-3"
    style="background-color: var(--color-surface); border-color: var(--color-border); box-shadow: var(--shadow-3d);"
    data-testid="yamanaka-threlte-prototype-stage"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 class="text-sm font-black tracking-tight" style="color: var(--color-text);">
          Yamanaka 3D GLTF Viewport
        </h3>
        <p class="text-[11.5px]" style="color: var(--color-text-muted);">
          Inspect cel-shaded and ink-outlined 3D GLTF geometry, PBR materials, wireframe, and 4-view turnaround angles.
        </p>
      </div>
      {#if currentAssetId && !isGenerating}
        <button
          type="button"
          onclick={() => { modalOpen = true; }}
          class="btn-3d px-3 py-1.5 rounded-[5px] text-xs font-bold cursor-pointer border"
          style="background-color: var(--color-bg); border-color: var(--color-border); color: var(--color-text);"
        >
          Open Full Synthesis Modal
        </button>
      {/if}
    </div>
    <ThreeViewport
      glbUrl={currentGlbUrl}
      {liveKey}
      height="420px"
      {triangleCount}
      {vertexCount}
      {isWatertight}
      turnaroundMode={turnaroundRequested}
      {renderProfile}
    />
  </section>

  <!-- Summary Strip: View 3D Model / Open Synthesis -->
  {#if currentAssetId || isGenerating}
    <div
      class="glass-card-3d p-4 rounded-[5px] border flex flex-wrap items-center justify-between gap-3"
      style="background-color: var(--color-surface); border-color: var(--color-border); box-shadow: var(--shadow-3d);"
    >
      <div class="flex items-center gap-3">
        <div>
          <span class="text-xs font-bold block" style="color: var(--color-text);">
            {isGenerating ? 'Synthesis in progress...' : 'Active 3D Asset'}
          </span>
          {#if currentAssetId && !isGenerating}
            <span class="text-[10px] font-mono text-muted-themed">
              ID: {currentAssetId}
            </span>
          {/if}
        </div>
      </div>
      <button
        type="button"
        onclick={() => { modalOpen = true; }}
        class="btn-3d px-4 py-2 rounded-[5px] text-xs font-bold transition-all cursor-pointer flex items-center gap-2 border"
        style="background-color: var(--color-bg); border-color: var(--color-border); color: var(--color-text);"
      >
        <svg class="w-4 h-4 text-status-info" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
        </svg>
        <span>View 3D Model</span>
      </button>
    </div>
  {/if}

  <!-- 3. Refine (fork) panel for the selected asset -->
  {#if currentAssetId && !isGenerating}
    <RefinePanel assetId={currentAssetId} partNames={currentPartNames} onRefined={handleRefinedAsset} />
  {/if}

  <!-- 4. Recent 3D Assets (full width at the bottom, infinite scroll) -->
  <RecentAssetsCard assets={recentAssets} total={assetsTotal} loading={loadingAssets} error={assetsError} hasMore={hasMoreAssets} onLoadMore={handleLoadMoreAssets} currentAssetId={currentAssetId} onSelect={selectAsset} />
</div>

<SynthesisModal open={modalOpen} {isGenerating} progress={synthesisProgress} statusText={activeNarrative} pipeline={pipelineState} partNames={currentPartNames} assetId={currentAssetId} glbUrl={currentGlbUrl} glbKey={liveKey} turnaroundMode={turnaroundRequested} stats={{ triangleCount, vertexCount, isWatertight }} error={synthesisError} onClose={() => { modalOpen = false; }} onRetry={startGeneration} onRefined={handleRefinedAsset} />