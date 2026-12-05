<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { toast } from '#lib/state/toast.svelte.ts';
  import { analyzePromptVisuals } from '#lib/features/studio3d/promptArtAnalyzer.ts';
  import { resolveCharacterDisplayList } from '#lib/features/studio3d/threlteEpisodeAssets.ts';
  import type { ClientRenderMode } from '#lib/features/studio3d/renderCapabilities.ts';
  import type { EpisodeSpec } from '#lib/features/studio3d/threlteEpisodeDirector.ts';
  import {
    filterSelectableTextModels,
    isCustomModelSentinel,
    isNineRouterModelEntry,
    resolveCustomInputTransition,
    resolveModelSelectTransition,
    resolveSubmittedModel,
    syncCatalogSelection,
    validateCustomModelSelection,
    type NineRouterHealthStatus
  } from '#lib/features/studio3d/modelSelectionGuard.ts';
  import Canvas2DArtStage from './Canvas2DArtStage.svelte';
  import SourceImageDropzone from './SourceImageDropzone.svelte';
  import YamanakaAudioControls from './YamanakaAudioControls.svelte';
  import YamanakaAudioStatusPlayer from './YamanakaAudioStatusPlayer.svelte';
  import {
    YAMANAKA_2D_MODEL_FALLBACKS,
    YAMANAKA_MAX_SOURCE_IMAGES,
    YAMANAKA_PRESET_FALLBACKS,
    buildPresetQuickPayload,
    fetchYamanaka2DModels,
    generateStoryboard,
    normalizeCompiledPanels,
    normalizeSimpleQuality,
    parseAudioSseProgress,
    resolveAudioPayloadFields,
    resolveSimplePresetMeta,
    startAnimeRenderJob,
    type AnimeRenderJobSummary, type SimpleQualityMode, type StoryboardPanelItem,
    type Yamanaka2DModelOption, type YamanakaAudioEngine, type YamanakaAudioJobState,
    type YamanakaAudioLanguage, type YamanakaDubLanguage, type YamanakaPresetConfig, type YamanakaSourceImage
  } from './yamanakaClient.ts';

  interface ChatTurn {
    id: string;
    role: 'user' | 'assistant';
    text: string;
    presetId?: YamanakaPresetConfig['id']; presetLabel?: string; modelId?: string;
    quality?: SimpleQualityMode; sourceImages?: YamanakaSourceImage[];
    spec?: (EpisodeSpec & Record<string, unknown>) | null; panels?: StoryboardPanelItem[]; shotCount?: number;
    audioLanguage?: YamanakaAudioLanguage; dubLanguage?: YamanakaDubLanguage;
    audioEngine?: YamanakaAudioEngine; voiceMap?: Record<string, string>; audioState?: YamanakaAudioJobState | null;
    videoUrl?: string | null; videoJobId?: string | null;
    exporting?: boolean; exportProgress?: number; exportStage?: string; error?: string;
  }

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
  let selectedShotCount = $state<number>(4);
  let models2d = $state<readonly Yamanaka2DModelOption[]>(YAMANAKA_2D_MODEL_FALLBACKS);
  let nineRouterStatus = $state<NineRouterHealthStatus | null>(null);
  let rawNineRouterGroup = $state<readonly Yamanaka2DModelOption[] | undefined>(undefined);
  let selectedModelId = $state<string>('');
  let isCustomModel = $state(false);
  let customModelInput = $state('');
  let customModelError = $state('');
  let sourceImages = $state<YamanakaSourceImage[]>([]);
  let showUploader = $state(false);
  let prompt = $state('');
  let isGenerating = $state(false);
  let generateError = $state('');
  let turns = $state<ChatTurn[]>([]);
  let lastBasePrompt = $state('');
  let activeExportStream: EventSource | null = null;
  let audioLanguage = $state<YamanakaAudioLanguage>('en');
  let dubLanguage = $state<YamanakaDubLanguage>('none');
  let audioEngine = $state<YamanakaAudioEngine>('edge-tts');
  let voiceMap = $state<Record<string, string>>({});
  const deckSpeakerNames = $derived.by(() => {
    const latestSpec = [...turns].reverse().find((t) => Array.isArray(t.spec?.characters) && t.spec.characters.length > 1)?.spec;
    return latestSpec ? resolveCharacterDisplayList(latestSpec.characters, String(latestSpec.prompt || prompt)).names : [];
  });

  const activePreset = $derived(
    presets.find((item) => item.id === selectedPresetId) || presets[0] || YAMANAKA_PRESET_FALLBACKS[0]
  );
  const activePresetMeta = $derived(resolveSimplePresetMeta(activePreset));
  const selectableModels2d = $derived(
    filterSelectableTextModels(models2d, nineRouterStatus, rawNineRouterGroup)
  );
  const nineRouterModels = $derived(selectableModels2d.filter((m) => isNineRouterModelEntry(m)));
  const bridgedTextModels = $derived(selectableModels2d.filter((m) => !isNineRouterModelEntry(m)));
  const activeModelLabel = $derived(
    selectedModelId ? selectedModelId : 'Inherited Priority (Automatic Smart Router)'
  );

  $effect(() => {
    if (isCustomModelSentinel(selectedModelId)) {
      selectedModelId = '';
      isCustomModel = false;
      customModelInput = '';
      return;
    }
    if (selectedModelId && !validateCustomModelSelection(selectedModelId, nineRouterStatus, models2d, rawNineRouterGroup).ok) {
      selectedModelId = '';
    }
  });

  function handleModelChange(val: string): void {
    const next = resolveModelSelectTransition(val, selectedModelId, nineRouterStatus, models2d, rawNineRouterGroup);
    isCustomModel = next.isCustom;
    customModelError = next.error;
    if (next.customInput !== undefined) customModelInput = next.customInput;
    selectedModelId = next.selectedModel;
  }

  function applyCustomModel(): void {
    const next = resolveCustomInputTransition(customModelInput, nineRouterStatus, models2d, rawNineRouterGroup, { closeOnValid: true });
    customModelError = next.error;
    selectedModelId = next.selectedModel;
    isCustomModel = next.isCustom;
  }

  onMount(async () => {
    try {
      const res = await fetchYamanaka2DModels();
      if (res?.success && Array.isArray(res.models)) {
        const synced = syncCatalogSelection(res, { currentSelected: selectedModelId });
        nineRouterStatus = synced.nineRouterStatus;
        rawNineRouterGroup = synced.nineRouterGroup;
        models2d = synced.models;
        selectedModelId = synced.selectedModel;
      }
    } catch {
      // Keep Inherited Priority (Automatic Smart Router) when offline
    }
  });

  function closeExportStream(): void {
    if (activeExportStream) {
      activeExportStream.close();
      activeExportStream = null;
    }
  }

  function selectPreset(preset: YamanakaPresetConfig): void {
    selectedPresetId = preset.id;
    generateError = '';
  }

  function startNewChat(): void {
    closeExportStream();
    turns = [];
    lastBasePrompt = '';
    generateError = '';
    prompt = '';
  }

  function updateTurn(turnId: string, patch: Partial<ChatTurn>): void {
    turns = turns.map((t) => (t.id === turnId ? { ...t, ...patch } : t));
  }

  async function handleQuickGenerate(overridePrompt?: string): Promise<void> {
    if (isGenerating) return;
    const raw = (overridePrompt !== undefined ? overridePrompt : prompt).trim();
    const userText = raw || activePresetMeta.starterPrompt;
    const effectivePrompt = turns.length > 0 && lastBasePrompt && userText.length < 64 && !raw.includes(lastBasePrompt)
      ? `${lastBasePrompt}, ${userText}`
      : userText;

    const attachedSnapshot = [...sourceImages];
    const safeModelId = resolveSubmittedModel(selectedModelId, nineRouterStatus, models2d, rawNineRouterGroup) || '';
    const userTurnId = `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const assistantTurnId = `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    turns = [
      ...turns,
      {
        id: userTurnId,
        role: 'user',
        text: userText,
        presetId: activePreset.id,
        presetLabel: activePreset.label,
        modelId: safeModelId,
        quality: qualityMode,
        sourceImages: attachedSnapshot
      }
    ];
    prompt = '';
    isGenerating = true;
    generateError = '';

    try {
      const targetPreset = attachedSnapshot.length === 0
        && activePreset.id === 'product_shot'
        && analyzePromptVisuals(effectivePrompt, activePreset.id).category === 'character'
        ? (presets.find((p) => p.id === 'character') || activePreset)
        : activePreset;
      const payload = buildPresetQuickPayload(targetPreset, effectivePrompt, qualityMode, computeMode, {
        model: safeModelId,
        sourceImages: attachedSnapshot,
        shotCount: selectedShotCount,
        audioLanguage, dubLanguage, voiceMap, audioEngine
      });
      const res = await generateStoryboard(payload);
      const specWithAudio = { ...res.spec, ...resolveAudioPayloadFields({ audioLanguage, dubLanguage, voiceMap, audioEngine }) };
      const panels = normalizeCompiledPanels(res.panels, specWithAudio);
      lastBasePrompt = effectivePrompt;

      const resolvedModelLabel = res.model_used || activeModelLabel;
      const resolvedTurnModel = resolveSubmittedModel(res.model_used || safeModelId, nineRouterStatus, models2d, rawNineRouterGroup) || '';
      turns = [
        ...turns,
        {
          id: assistantTurnId,
          role: 'assistant',
          text: `Generated ${panels.length} scene frames with ${targetPreset.label} (${resolvedModelLabel}).`,
          presetId: targetPreset.id,
          presetLabel: targetPreset.label,
          modelId: resolvedTurnModel,
          quality: qualityMode,
          shotCount: selectedShotCount,
          sourceImages: attachedSnapshot,
          audioLanguage, dubLanguage, audioEngine, voiceMap: { ...voiceMap },
          spec: specWithAudio,
          panels
        }
      ];
      toast.success(`Generated ${panels.length} scene frames for ${activePreset.label}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      generateError = msg;
      turns = [
        ...turns,
        {
          id: assistantTurnId,
          role: 'assistant',
          text: 'Could not generate 2D preview.',
          error: msg
        }
      ];
      toast.error('Could not generate preview: ' + msg);
    } finally {
      isGenerating = false;
    }
  }

  async function handleExportTurnVideo(turn: ChatTurn): Promise<void> {
    if (!turn.spec || turn.exporting) return;
    closeExportStream();
    updateTurn(turn.id, {
      exporting: true,
      exportProgress: 8,
      exportStage: 'Preparing video clip...',
      error: ''
    });

    try {
      const turnPreset = presets.find((p) => p.id === turn.presetId) || activePreset;
      const safeTurnModel = resolveSubmittedModel(turn.modelId || selectedModelId, nineRouterStatus, models2d, rawNineRouterGroup) || '';
      const payload = buildPresetQuickPayload(
        turnPreset,
        String(turn.spec.prompt || turn.spec.title || activePresetMeta.starterPrompt),
        turn.quality || qualityMode,
        computeMode,
        {
          model: safeTurnModel,
          sourceImages: turn.sourceImages || sourceImages,
          shotCount: turn.shotCount || turn.panels?.length || selectedShotCount,
          stage: (turn.spec.stage === 'sprite' || turn.spec.stage === 'art') ? turn.spec.stage : undefined,
          audioLanguage: audioLanguage || turn.audioLanguage,
          dubLanguage: dubLanguage || turn.dubLanguage,
          voiceMap: Object.keys(voiceMap).length > 0 ? voiceMap : turn.voiceMap,
          audioEngine: audioEngine || turn.audioEngine
        }
      );
      const res = await startAnimeRenderJob({ ...payload, storySpec: turn.spec });
      const job: AnimeRenderJobSummary = { job_id: res.job_id, status: 'rendering', video_url: res.video_url, stream_url: res.stream_url };
      updateTurn(turn.id, { videoJobId: job.job_id, exportStage: 'Rendering scenes into MP4...', audioState: null });

      const es = new EventSource(res.stream_url, { withCredentials: true });
      activeExportStream = es;
      es.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data || '{}');
          const curTurn = turns.find((t) => t.id === turn.id);
          const nextAudio = parseAudioSseProgress(data, curTurn?.audioState ?? null);
          if (nextAudio) updateTurn(turn.id, { audioState: nextAudio });
          if (typeof data.percent === 'number') {
            updateTurn(turn.id, { exportProgress: Math.min(100, Math.round(data.percent)) });
          }
          if (data.status === 'completed' || data.event === 'completed' || data.event === 'job_completed') {
            updateTurn(turn.id, {
              exporting: false, exportProgress: 100, exportStage: 'Video clip ready.',
              videoUrl: data.video_url || job.video_url || null
            });
            closeExportStream();
            toast.success('Your 2D video clip is ready.');
          } else if (data.status === 'failed' || data.event === 'failed' || data.event === 'job_failed') {
            updateTurn(turn.id, {
              exporting: false,
              error: data.error || 'Video export failed.'
            });
            closeExportStream();
          }
        } catch {
          // Ignore malformed SSE heartbeats
        }
      };
      es.onerror = () => {
        updateTurn(turn.id, { exporting: false });
        closeExportStream();
      };
    } catch (err) {
      updateTurn(turn.id, {
        exporting: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  onDestroy(() => {
    closeExportStream();
  });
</script>

<div class="glass-card-3d flex flex-col overflow-hidden" data-testid="yamanaka-chat-studio">
  <!-- ChatGPT-style Top Bar: Mode Switcher + 2D Model Selector + Style Presets + New Chat -->
  <div class="p-4 sm:p-5 border-b space-y-3" style="border-color: var(--am-line);">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <div class="am-well p-1 rounded-[12px] inline-flex items-center gap-1" role="group" aria-label="Studio workspace switcher">
          <span class="btn-3d-primary px-3 py-1.5 rounded-[9px] text-xs font-extrabold">
            2D Studio
          </span>
          <a
            href="/3d/maker"
            class="px-3 py-1.5 rounded-[9px] text-xs font-bold transition-colors"
            style="color: var(--am-ink-2);"
          >
            3D Studio
          </a>
        </div>

        <select
          id="yamanaka-2d-model-select"
          value={isCustomModel ? '__custom__' : selectedModelId}
          onchange={(e) => handleModelChange(e.currentTarget.value)}
          aria-label="Select text/LLM model for 2D generation"
          data-testid="yamanaka-2d-model-select"
          class="input-theme px-3 py-2 text-xs font-mono font-semibold max-w-[340px]"
        >
          <option value="">Inherited Priority (Automatic Smart Router)</option>
          {#if selectedModelId && !isCustomModelSentinel(selectedModelId) && !selectableModels2d.some((m) => m.id === selectedModelId) && !isCustomModel}
            <option value={selectedModelId}>{selectedModelId} (Active Assignment)</option>
          {/if}
          {#if nineRouterModels.length > 0}
            <optgroup label="9router Endpoints (Auto-Detected Local Gateway)">
              {#each nineRouterModels as m (m.id)}
                <option value={m.id}>{m.id} ({m.model_name || m.bridge || 'Active'})</option>
              {/each}
            </optgroup>
          {/if}
          {#if bridgedTextModels.length > 0}
            <optgroup label="Client Coding Agents & LLM Bridges">
              {#each bridgedTextModels as m (m.id)}
                <option value={m.id}>{m.id} ({m.model_name || m.bridge || 'Client'}{m.bridge && !String(m.model_name || '').toLowerCase().includes(String(m.bridge).toLowerCase()) ? ` · ${m.bridge}` : ''})</option>
              {/each}
            </optgroup>
          {/if}
          <option value="__custom__">Custom model string...</option>
        </select>

        {#if isCustomModel}
          <div class="flex items-center gap-1.5">
            <input
              type="text"
              bind:value={customModelInput}
              placeholder="e.g. ag/claude-sonnet-4-6"
              class="input-theme px-2.5 py-1.5 text-xs font-mono w-48"
              onkeydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyCustomModel(); } }}
            />
            <button type="button" onclick={applyCustomModel} class="btn-3d px-2.5 py-1.5 text-xs font-bold cursor-pointer">
              Set
            </button>
          </div>
        {/if}
        {#if customModelError}
          <span role="alert" class="text-[11px] font-semibold text-status-danger">
            {customModelError}
          </span>
        {/if}
      </div>

      <div class="flex items-center gap-2">
        {#if presetsLoading}
          <span class="text-[11px]" style="color: var(--am-ink-3);">Loading styles...</span>
        {:else if presetsSource === 'live'}
          <span class="am-well-pill px-2.5 py-1 text-[11px] font-semibold" style="color: var(--am-ink-2);">
            {presets.length} styles
          </span>
        {/if}
        <button
          type="button"
          onclick={startNewChat}
          data-testid="yamanaka-new-chat-btn"
          class="btn-3d px-3 py-1.5 text-xs font-bold cursor-pointer"
        >
          New Chat
        </button>
      </div>
    </div>

    <!-- Compact Style Preset Pills -->
    <div class="flex flex-wrap items-center gap-2" data-testid="yamanaka-preset-grid">
      {#each presets as preset (preset.id)}
        {@const selected = selectedPresetId === preset.id}
        <button
          type="button"
          onclick={() => selectPreset(preset)}
          aria-pressed={selected}
          data-testid="yamanaka-preset-{preset.id}"
          class="px-3 py-1.5 rounded-full text-xs font-bold border transition-all cursor-pointer {selected ? 'btn-3d-primary border-transparent' : 'am-well'}"
          style={!selected ? 'border-color: var(--am-line-strong); color: var(--am-ink-2);' : ''}
        >
          {preset.label}
        </button>
      {/each}
    </div>
  </div>

  <!-- Scrollable Conversational Thread -->
  <div class="p-4 sm:p-6 space-y-5 min-h-[340px] max-h-[68vh] overflow-y-auto" data-testid="yamanaka-chat-thread">
    {#if turns.length === 0}
      <div class="py-8 text-center max-w-2xl mx-auto space-y-4">
        <h2 class="font-display text-xl sm:text-2xl font-extrabold tracking-tight" style="color: var(--am-ink);">
          What 2D art or product showcase should we create?
        </h2>
        <p class="text-xs sm:text-sm leading-relaxed" style="color: var(--am-ink-2);">
          Describe your idea below, pick a 2D model, or upload up to 40 photos. Follow up in chat to refine scenes or export an MP4 clip.
        </p>
        <div class="flex flex-wrap justify-center gap-2 pt-1">
          {#each ['Red pen with drawing book in bright studio light', 'Minimalist matte ceramic mug on a warm wooden desk', 'Cozy sunlit reading room with bookshelves and plants'] as idea}
            <button
              type="button"
              onclick={() => handleQuickGenerate(idea)}
              class="am-well px-3.5 py-2 rounded-full text-xs font-semibold border cursor-pointer hover:opacity-90"
              style="border-color: var(--am-line-strong); color: var(--am-ink);"
            >
              {idea}
            </button>
          {/each}
        </div>
      </div>
    {:else}
      {#each turns as turn (turn.id)}
        {#if turn.role === 'user'}
          <div class="flex justify-end">
            <div class="max-w-[85%] rounded-[18px] px-4 py-3 space-y-2 border" style="background: color-mix(in srgb, var(--theme-focus) 14%, var(--am-surface)); border-color: color-mix(in srgb, var(--theme-focus) 32%, var(--am-line-strong));">
              <p class="text-sm font-medium leading-relaxed" style="color: var(--am-ink);">
                {turn.text}
              </p>
              {#if turn.sourceImages && turn.sourceImages.length > 0}
                <div class="flex flex-wrap gap-1.5 pt-1">
                  {#each turn.sourceImages as img, i (img.id)}
                    <div class="w-11 h-11 rounded-[8px] overflow-hidden border relative" style="border-color: var(--am-line-strong);">
                      <img src={img.url} alt={img.label} class="w-full h-full object-cover" />
                      <span class="absolute bottom-0 right-0 px-1 bg-black/75 text-white text-[9px] font-mono">#{i + 1}</span>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>
          </div>
        {:else}
          <div class="flex justify-start" data-testid="yamanaka-quick-result">
            <div class="w-full rounded-[18px] p-4 space-y-3 am-well border" style="border-color: var(--am-line-strong);">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <p class="text-xs font-bold" style="color: var(--am-ink);">
                  {turn.text}
                </p>
                {#if turn.spec && turn.panels && turn.panels.length > 0}
                  <div class="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onclick={() => handleExportTurnVideo(turn)}
                      disabled={turn.exporting}
                      data-testid="yamanaka-quick-export-btn"
                      class="btn-3d px-3 py-1.5 text-xs font-bold cursor-pointer disabled:opacity-60"
                    >
                      {turn.exporting ? `Creating Video (${turn.exportProgress || 0}%)...` : 'Create Video Clip'}
                    </button>
                    <button
                      type="button"
                      onclick={() => { onSendToAnime(turn.spec!, turn.panels!); onOpenAdvanced(); }}
                      class="btn-3d px-3 py-1.5 text-xs font-bold cursor-pointer"
                    >
                      Refine Shots
                    </button>
                  </div>
                {/if}
              </div>

              {#if turn.error}
                <div role="alert" class="p-2.5 rounded-[10px] border badge-status badge-status-danger text-xs font-semibold">
                  {turn.error}
                </div>
              {/if}

              {#if turn.videoUrl}
                <div class="p-3 rounded-[10px] border flex flex-wrap items-center justify-between gap-2 text-xs" style="border-color: var(--am-line-strong);">
                  <span class="font-bold" style="color: var(--am-ink);">Your video clip is ready.</span>
                  <a href={turn.videoUrl} download="{turn.videoJobId || 'yamanaka'}.mp4" class="btn-3d-primary px-3.5 py-1.5 text-xs font-extrabold inline-flex items-center">
                    Download Video
                  </a>
                </div>
              {/if}
              <YamanakaAudioStatusPlayer audioState={turn.audioState || null} audioLanguage={turn.audioLanguage || audioLanguage} dubLanguage={turn.dubLanguage || dubLanguage} audioEngine={turn.audioEngine || audioEngine} />

              {#if turn.spec && turn.panels && turn.panels.length > 0}
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {#each turn.panels.slice(0, Math.max(selectedShotCount, 4, turn.panels.length, turn.sourceImages?.length || 0)) as panel, idx (panel.shotId)}
                    {@const srcImg = turn.sourceImages && turn.sourceImages.length > 0 ? turn.sourceImages[idx % turn.sourceImages.length] : null}
                    {@const llmScenes = Array.isArray((turn.spec as Record<string, any>)?.llmArtwork?.scenes) ? ((turn.spec as Record<string, any>).llmArtwork.scenes as Array<{ svg?: string; layers?: Record<string, string> }>) : []}
                    {@const matchedLlm = llmScenes[idx] || null}
                    {@const sceneSvg = panel.svg || matchedLlm?.svg || null}
                    {@const sceneLayers = panel.layers || matchedLlm?.layers || null}
                    <article class="rounded-[12px] p-2 space-y-1.5 border min-w-0" style="border-color: var(--am-line-strong); background: var(--am-surface);">
                      <div class="aspect-video w-full rounded-[8px] overflow-hidden">
                        <Canvas2DArtStage
                          prompt={String(turn.spec.prompt || turn.spec.title || '')}
                          presetId={String(turn.spec?.stylePreset || turn.presetId || selectedPresetId)}
                          modelId={turn.modelId || selectedModelId}
                          shotIndex={idx}
                          shotName={panel.name}
                          sceneType={panel.sceneType}
                          biome={panel.biome || String(turn.spec?.biome || '')}
                          lightingPreset={panel.light}
                          cameraAngle={panel.cameraAngle || ''}
                          actionBeat={panel.actionBeat || panel.caption || ''}
                          shotPose={panel.pose || ''}
                          shotExpression={panel.expression || ''}
                          sourceImageUrl={srcImg?.url || null}
                          sourceImageLabel={srcImg?.label || ''}
                          svgMarkup={sceneSvg}
                          svgLayers={sceneLayers}
                          specCharacters={turn.spec?.characters}
                          width="100%"
                          height="100%"
                        />
                      </div>
                      <p class="text-[11px] font-bold truncate" style="color: var(--am-ink);">
                        Scene {idx + 1}: {srcImg ? srcImg.label : panel.name}
                      </p>
                      {#if panel.caption}
                        <p class="text-[10px] leading-snug truncate" style="color: var(--am-ink-2);">{panel.caption}</p>
                      {/if}
                    </article>
                  {/each}
                </div>
              {/if}
            </div>
          </div>
        {/if}
      {/each}

      {#if isGenerating}
        <div class="flex justify-start">
          <div class="am-well px-4 py-2.5 rounded-[14px] text-xs font-semibold" style="color: var(--am-ink-2);">
            Generating 2D art scenes with {activeModelLabel}...
          </div>
        </div>
      {/if}
    {/if}
  </div>

  <!-- ChatGPT-style Bottom Composer -->
  <div class="p-4 border-t space-y-3" style="border-color: var(--am-line); background: color-mix(in srgb, var(--am-surface) 75%, transparent);">
    {#if showUploader || sourceImages.length > 0}
      <SourceImageDropzone bind:images={sourceImages} maxImages={YAMANAKA_MAX_SOURCE_IMAGES} />
    {/if}

    {#if generateError}
      <div role="alert" class="p-2.5 rounded-[10px] border badge-status badge-status-danger text-xs font-semibold">
        {generateError}
      </div>
    {/if}

    <form
      class="space-y-2.5"
      onsubmit={(e) => {
        e.preventDefault();
        handleQuickGenerate();
      }}
    >
      <textarea
        id="yamanaka-quick-prompt"
        rows="2"
        bind:value={prompt}
        placeholder="Message Yamanaka 2D Studio... (Enter to generate, Shift+Enter for newline)"
        data-testid="yamanaka-quick-prompt"
        onkeydown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleQuickGenerate();
          }
        }}
        class="input-theme w-full px-3.5 py-2.5 text-sm leading-relaxed"
      ></textarea>

      <YamanakaAudioControls bind:audioLanguage bind:dubLanguage bind:audioEngine bind:voiceMap characters={deckSpeakerNames} compact={true} idPrefix="deck-audio" />

      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onclick={() => { showUploader = !showUploader; }}
            data-testid="yamanaka-toggle-upload-btn"
            class="btn-3d min-h-[40px] px-3 py-1.5 text-xs font-bold cursor-pointer inline-flex items-center gap-1.5"
          >
            <span>+ Product Images</span>
            {#if sourceImages.length > 0}
              <span class="px-1.5 py-0.5 rounded-full text-[10px] font-mono bg-black/25">{sourceImages.length}</span>
            {/if}
          </button>

          <div class="inline-flex flex-wrap items-center gap-1" role="group" aria-label="Scene count" data-testid="yamanaka-scenes-toggle">
            {#each [2, 4, 6, 12, 24, 40] as count (count)}
              {@const activeCount = selectedShotCount === count}
              <button
                type="button"
                aria-pressed={activeCount}
                onclick={() => { selectedShotCount = count; }}
                data-testid="yamanaka-scenes-{count}"
                class="min-h-[40px] px-2.5 py-1.5 rounded-[10px] text-xs font-bold border cursor-pointer {activeCount ? 'btn-3d-primary border-transparent' : 'am-well'}"
                style={!activeCount ? 'border-color: var(--am-line-strong); color: var(--am-ink);' : ''}
              >
                {count} Scenes
              </button>
            {/each}
          </div>

          <div class="inline-flex items-center gap-1" role="group" aria-label="Output quality" data-testid="yamanaka-quality-toggle">
            <button
              type="button"
              aria-pressed={qualityMode === 'auto'}
              onclick={() => { qualityMode = normalizeSimpleQuality('auto'); }}
              data-testid="yamanaka-quality-auto"
              class="min-h-[40px] px-3 py-1.5 rounded-[10px] text-xs font-bold border cursor-pointer {qualityMode === 'auto' ? 'btn-3d-primary border-transparent' : 'am-well'}"
              style={qualityMode !== 'auto' ? 'border-color: var(--am-line-strong); color: var(--am-ink);' : ''}
            >
              Auto
            </button>
            <button
              type="button"
              aria-pressed={qualityMode === 'high'}
              onclick={() => { qualityMode = normalizeSimpleQuality('high'); }}
              data-testid="yamanaka-quality-high"
              class="min-h-[40px] px-3 py-1.5 rounded-[10px] text-xs font-bold border cursor-pointer {qualityMode === 'high' ? 'btn-3d-primary border-transparent' : 'am-well'}"
              style={qualityMode !== 'high' ? 'border-color: var(--am-line-strong); color: var(--am-ink);' : ''}
            >
              High Quality
            </button>
          </div>
        </div>

        <button
          type="submit"
          disabled={isGenerating}
          data-testid="yamanaka-quick-generate-btn"
          class="btn-3d-primary min-h-[40px] px-5 py-2 text-xs font-extrabold cursor-pointer disabled:opacity-60"
        >
          {isGenerating ? 'Generating...' : 'Send'}
        </button>
      </div>
    </form>
  </div>
</div>
