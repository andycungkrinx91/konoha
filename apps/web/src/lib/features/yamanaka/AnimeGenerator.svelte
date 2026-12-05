<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { toast } from '#lib/state/toast.svelte.ts';
  import AnimeEpisodeStage from '#lib/features/studio3d/AnimeEpisodeStage.svelte';
  import { analyzePromptVisuals } from '#lib/features/studio3d/promptArtAnalyzer.ts';
  import { resolveCharacterDisplayList } from '#lib/features/studio3d/threlteEpisodeAssets.ts';
  import { DEFAULT_EPISODE_SPEC, type EpisodeFrameState, type EpisodeSpec } from '#lib/features/studio3d/threlteEpisodeDirector.ts';
  import type { ClientRenderMode, EffectiveClientProfile } from '#lib/features/studio3d/renderCapabilities.ts';
  import YamanakaAudioControls from './YamanakaAudioControls.svelte';
  import YamanakaAudioStatusPlayer from './YamanakaAudioStatusPlayer.svelte';
  import {
    YAMANAKA_MAX_SHOT_COUNT, YAMANAKA_MAX_STUDIO_DURATION_SECONDS,
    ANIME_RESOLUTION_PRESETS, BIOME_OPTIONS, LIGHTING_OPTIONS, SCENE_TYPE_OPTIONS, VFX_THEME_OPTIONS,
    generateStoryboard, listAnimeRenderJobs, parseAudioSseProgress, resolveAudioPayloadFields, startAnimeRenderJob,
    type AnimeRenderJobSummary, type YamanakaAudioEngine, type YamanakaAudioJobState,
    type YamanakaAudioLanguage, type YamanakaDubLanguage, type YamanakaPresetConfig
  } from './yamanakaClient.ts';

  let {
    computeMode = 'auto' as ClientRenderMode,
    selectedPreset = null as YamanakaPresetConfig['id'] | null,
    importedSpec = null as (EpisodeSpec & Record<string, unknown>) | null,
    onClearImportedSpec = null as (() => void) | null
  }: {
    computeMode?: ClientRenderMode;
    selectedPreset?: YamanakaPresetConfig['id'] | null;
    importedSpec?: (EpisodeSpec & Record<string, unknown>) | null;
    onClearImportedSpec?: (() => void) | null;
  } = $props();

  let prompt = $state('Two village couriers cross a sunlit wooden bridge as cherry petals drift across the water.');
  let biome = $state('village_bridge');
  let sceneType = $state('dialogue');
  let lightingPreset = $state('anime-cel');
  let vfxTheme = $state('petals');
  let resolutionId = $state('640x360');
  let fps = $state(24);
  let durationSeconds = $state(8);
  let shotCount = $state(4);

  let activeSpec = $state<EpisodeSpec & Record<string, unknown>>(DEFAULT_EPISODE_SPEC as EpisodeSpec & Record<string, unknown>);
  let playing = $state(true);
  let manualFrame = $state(0);
  let letterbox = $state(true);
  let showHud = $state(true);
  let liveFrameState = $state<EpisodeFrameState | null>(null);
  let resolvedClientEngine = $state<EffectiveClientProfile | null>(null);

  let isUpdatingPreview = $state(false);
  let previewError = $state('');

  let isRendering = $state(false);
  let renderError = $state('');
  let renderProgress = $state(0);
  let renderStageText = $state('');
  let activeJob = $state<AnimeRenderJobSummary | null>(null);
  let recentJobs = $state<AnimeRenderJobSummary[]>([]);
  let loadingJobs = $state(false);
  let jobsError = $state('');
  let jobEventSource: EventSource | null = null;
  let audioLanguage = $state<YamanakaAudioLanguage>('en');
  let dubLanguage = $state<YamanakaDubLanguage>('none');
  let audioEngine = $state<YamanakaAudioEngine>('edge-tts');
  let voiceMap = $state<Record<string, string>>({});
  let audioState = $state<YamanakaAudioJobState | null>(null);

  const speakerNames = $derived(
    Array.isArray(activeSpec?.characters) && activeSpec.characters.length > 1
      ? resolveCharacterDisplayList(activeSpec.characters, prompt).names
      : []
  );

  const selectedResolution = $derived(
    ANIME_RESOLUTION_PRESETS.find((r) => r.id === resolutionId) || ANIME_RESOLUTION_PRESETS[0]
  );

  const totalPreviewFrames = $derived.by(() => {
    const specFps = Number(activeSpec?.fps) > 0 ? Number(activeSpec.fps) : fps;
    const specDur = Number(activeSpec?.durationSec) > 0
      ? Number(activeSpec.durationSec)
      : Number(activeSpec?.totalFrames) > 0
        ? Number(activeSpec.totalFrames) / specFps
        : durationSeconds;
    return Math.max(1, Math.round(specFps * specDur));
  });

  $effect(() => {
    if (importedSpec) {
      activeSpec = importedSpec;
      if (typeof importedSpec.prompt === 'string' && importedSpec.prompt.trim()) {
        prompt = importedSpec.prompt;
      }
      if (typeof importedSpec.biome === 'string') biome = importedSpec.biome;
      if (typeof importedSpec.sceneType === 'string') sceneType = importedSpec.sceneType;
      if (typeof importedSpec.lightingPreset === 'string') lightingPreset = importedSpec.lightingPreset;
      if (typeof importedSpec.vfxTheme === 'string') vfxTheme = importedSpec.vfxTheme;
      if (Array.isArray(importedSpec.shots) && importedSpec.shots.length >= 2) {
        shotCount = Math.max(2, Math.min(YAMANAKA_MAX_SHOT_COUNT, importedSpec.shots.length));
      }
      const importedDur = Number(importedSpec.durationSec) > 0
        ? Number(importedSpec.durationSec)
        : (Number(importedSpec.totalFrames) > 0 && Number(importedSpec.fps) > 0 ? Number(importedSpec.totalFrames) / Number(importedSpec.fps) : 0);
      if (importedDur > 0) {
        durationSeconds = Math.max(4, Math.min(YAMANAKA_MAX_STUDIO_DURATION_SECONDS, Math.round(importedDur)));
      }
      if (typeof importedSpec.letterbox === 'boolean') {
        letterbox = importedSpec.letterbox;
      }
      if (typeof importedSpec.audioLanguage === 'string') audioLanguage = importedSpec.audioLanguage as YamanakaAudioLanguage;
      if (typeof importedSpec.dubLanguage === 'string') dubLanguage = importedSpec.dubLanguage as YamanakaDubLanguage;
      if (typeof importedSpec.audioEngine === 'string') audioEngine = importedSpec.audioEngine as YamanakaAudioEngine;
      if (importedSpec.voiceMap && typeof importedSpec.voiceMap === 'object') {
        voiceMap = { ...(importedSpec.voiceMap as Record<string, string>) };
      }
      manualFrame = 0;
    }
  });

  function resolvedPresetForPrompt(rawPrompt: string): YamanakaPresetConfig['id'] | undefined {
    if (selectedPreset === 'product_shot' && rawPrompt.trim()) {
      const analysis = analyzePromptVisuals(rawPrompt, selectedPreset);
      if (analysis.category === 'character') return 'character';
    }
    return selectedPreset || undefined;
  }

  function closeStream(): void {
    if (jobEventSource) {
      jobEventSource.close();
      jobEventSource = null;
    }
  }

  async function refreshJobs(): Promise<void> {
    loadingJobs = true;
    jobsError = '';
    try {
      const res = await listAnimeRenderJobs();
      recentJobs = Array.isArray(res.jobs) ? res.jobs : [];
    } catch (err) {
      jobsError = err instanceof Error ? err.message : String(err);
    } finally {
      loadingJobs = false;
    }
  }

  async function handleUpdatePreview(): Promise<void> {
    if (isUpdatingPreview) return;
    if (!prompt.trim()) {
      previewError = 'Enter a scene prompt to update the live preview.';
      return;
    }

    isUpdatingPreview = true;
    previewError = '';
    try {
      const effectivePreset = resolvedPresetForPrompt(prompt);
      const res = await generateStoryboard({
        prompt: prompt.trim(),
        ...(effectivePreset ? { preset: effectivePreset } : {}),
        biome,
        sceneType,
        lightingPreset,
        vfxTheme,
        durationSeconds: Math.max(4, Math.min(YAMANAKA_MAX_STUDIO_DURATION_SECONDS, Number(durationSeconds) || 8)),
        fps: Number(fps),
        shotCount: Math.max(2, Math.min(YAMANAKA_MAX_SHOT_COUNT, Number(shotCount) || 4)),
        ...resolveAudioPayloadFields({ audioLanguage, dubLanguage, voiceMap, audioEngine })
      });
      activeSpec = res.spec;
      if (typeof res.spec?.letterbox === 'boolean') {
        letterbox = res.spec.letterbox;
      }
      manualFrame = 0;
      toast.success('Live 2D anime preview updated.');
    } catch (err) {
      previewError = err instanceof Error ? err.message : String(err);
      toast.error('Preview compilation failed: ' + previewError);
    } finally {
      isUpdatingPreview = false;
    }
  }

  async function handleRenderVideo(): Promise<void> {
    if (isRendering) return;
    if (!importedSpec && !prompt.trim()) {
      renderError = 'Provide a prompt or import a storyboard before rendering video.';
      return;
    }

    closeStream();
    isRendering = true;
    renderError = '';
    renderProgress = 5;
    audioState = null;
    renderStageText = `Dispatching ${computeMode.toUpperCase()} render worker...`;

    try {
      const candidateSpec = importedSpec || (activeSpec?.version === '4.0' ? activeSpec : undefined);
      const effectivePreset = resolvedPresetForPrompt(prompt || String(candidateSpec?.prompt || ''));
      const res = await startAnimeRenderJob({
        prompt: prompt.trim() || undefined,
        ...(effectivePreset ? { preset: effectivePreset } : {}),
        ...(candidateSpec ? { storySpec: candidateSpec } : {}),
        computeMode,
        width: selectedResolution.width,
        height: selectedResolution.height,
        fps: Number(fps),
        durationSeconds: Math.max(4, Math.min(YAMANAKA_MAX_STUDIO_DURATION_SECONDS, Number(durationSeconds) || 8)),
        shotCount: Math.max(2, Math.min(YAMANAKA_MAX_SHOT_COUNT, Number(shotCount) || 4)),
        biome,
        sceneType,
        lightingPreset,
        vfxTheme,
        ...resolveAudioPayloadFields({ audioLanguage, dubLanguage, voiceMap, audioEngine })
      });

      if (res.story_spec) {
        activeSpec = res.story_spec;
        if (typeof res.story_spec.letterbox === 'boolean') {
          letterbox = res.story_spec.letterbox;
        }
      }

      activeJob = {
        job_id: res.job_id,
        status: 'running',
        compute_mode: res.render_config?.requestedMode || computeMode,
        effective_mode: res.render_config?.effectiveMode || 'cpu',
        backend: res.render_config?.backend || 'CPU',
        encoder: res.render_config?.encoder || 'libx264',
        stream_url: res.stream_url,
        video_url: null,
        progress: 10
      };

      renderStageText = `Rendering via ${activeJob.backend} (${activeJob.encoder})...`;
      connectJobStream(res.stream_url, res.video_url);
    } catch (err) {
      isRendering = false;
      renderError = err instanceof Error ? err.message : String(err);
      toast.error('Failed to start 2D anime render: ' + renderError);
    }
  }

  function connectJobStream(streamUrl: string, fallbackVideoUrl: string): void {
    if (typeof window === 'undefined') return;
    closeStream();
    jobEventSource = new EventSource(streamUrl);

    jobEventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (!data || !data.event) return;
        const nextAudio = parseAudioSseProgress(data, audioState);
        if (nextAudio) audioState = nextAudio;
        const pct = typeof data.percent === 'number'
          ? data.percent
          : typeof data.progress === 'number'
            ? data.progress
            : null;
        if (pct !== null) {
          renderProgress = Math.max(renderProgress, Math.min(100, Math.round(pct)));
        }
        if (data.message || data.phase || data.stage) {
          const frameInfo = typeof data.frameIndex === 'number' && typeof data.totalFrames === 'number'
            ? ` (frame ${data.frameIndex + 1}/${data.totalFrames})`
            : '';
          renderStageText = `${String(data.message || data.phase || data.stage)}${frameInfo}`;
        }
        if (data.event === 'job_completed') {
          isRendering = false;
          renderProgress = 100;
          renderStageText = 'MP4 video rendered and ready.';
          activeJob = {
            ...(activeJob || { job_id: data.job_id || '' }),
            status: 'completed',
            effective_mode: data.compute?.effectiveMode || data.effectiveMode || data.effective_mode || activeJob?.effective_mode,
            backend: data.compute?.backend || data.backend || activeJob?.backend,
            encoder: data.compute?.encoder || data.encoder || activeJob?.encoder,
            video_url: data.video_url || fallbackVideoUrl,
            mix_url: data.mix_url || data.audio_url || activeJob?.mix_url,
            audio_url: data.audio_url || data.mix_url || activeJob?.audio_url,
            dub_audio_url: data.dub_audio_url || activeJob?.dub_audio_url,
            progress: 100
          };
          closeStream();
          toast.success('2D Anime MP4 render completed.');
          refreshJobs();
        } else if (data.event === 'job_failed') {
          isRendering = false;
          renderError = String(data.error || 'Anime render worker reported a failure.');
          activeJob = activeJob ? { ...activeJob, status: 'failed', error: renderError } : null;
          closeStream();
          toast.error('Render failed: ' + renderError);
          refreshJobs();
        }
      } catch (err) {
        isRendering = false;
        renderError = `Malformed render progress event: ${err instanceof Error ? err.message : String(err)}`;
        closeStream();
      }
    };

    jobEventSource.onerror = () => {
      if (jobEventSource?.readyState !== EventSource.CLOSED) return;
      if (isRendering) {
        isRendering = false;
        renderError = 'Anime render progress stream closed before completion.';
        closeStream();
        refreshJobs();
      }
    };
  }

  function stepFrame(delta: number): void {
    playing = false;
    const base = liveFrameState?.frameIndex ?? manualFrame;
    manualFrame = ((base + delta) % totalPreviewFrames + totalPreviewFrames) % totalPreviewFrames;
  }

  onMount(() => {
    refreshJobs();
  });

  onDestroy(() => {
    closeStream();
  });
</script>

<div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start" data-testid="yamanaka-anime-workspace">
  <!-- Live Interactive Stage & Transport -->
  <section class="glass-card-3d p-5 sm:p-6 xl:col-span-7 space-y-4 min-w-0">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="min-w-0">
        <h3 class="font-display text-lg font-extrabold tracking-tight truncate" style="color: var(--am-ink);">
          {activeSpec?.title || '2D Anime Stage Preview'}
        </h3>
        <p class="text-xs" style="color: var(--am-ink-2);">
          {resolvedClientEngine ? `${resolvedClientEngine.label}: ${resolvedClientEngine.reason}` : 'Probing client display capabilities...'}
        </p>
      </div>
      {#if liveFrameState}
        <span class="am-well-pill px-3 py-1 text-[11px] font-mono font-bold shrink-0" style="color: var(--am-ink);">
          {liveFrameState.shotId} · f{liveFrameState.frameIndex}/{liveFrameState.totalFrames}
        </span>
      {/if}
    </div>

    <div class="aspect-video w-full rounded-[14px] overflow-hidden border" style="border-color: var(--am-line-strong);">
      <AnimeEpisodeStage
        initialSpec={activeSpec}
        renderMode="always"
        renderProfile={computeMode}
        {playing}
        frameIndex={manualFrame}
        {letterbox}
        {showHud}
        width="100%"
        height="100%"
        onFrameEvaluated={(st) => { liveFrameState = st; }}
        onEngineResolved={(profile) => { resolvedClientEngine = profile; }}
      />
    </div>

    <!-- Transport & Frame Scrubber -->
    <div class="am-well p-3.5 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onclick={() => { playing = !playing; }}
            data-testid="anime-play-toggle"
            class="btn-3d-primary min-h-[44px] px-4 py-2 text-xs font-extrabold cursor-pointer"
          >
            {playing ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            onclick={() => stepFrame(-1)}
            aria-label="Step back one frame"
            class="btn-3d min-h-[44px] px-3 py-2 text-xs font-bold cursor-pointer"
          >
            Prev Frame
          </button>
          <button
            type="button"
            onclick={() => stepFrame(1)}
            aria-label="Step forward one frame"
            class="btn-3d min-h-[44px] px-3 py-2 text-xs font-bold cursor-pointer"
          >
            Next Frame
          </button>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={letterbox}
            onclick={() => { letterbox = !letterbox; }}
            class="btn-3d min-h-[44px] px-3 py-2 text-xs font-bold cursor-pointer"
          >
            Letterbox: {letterbox ? 'On' : 'Off'}
          </button>
          <button
            type="button"
            aria-pressed={showHud}
            onclick={() => { showHud = !showHud; }}
            class="btn-3d min-h-[44px] px-3 py-2 text-xs font-bold cursor-pointer"
          >
            HUD: {showHud ? 'On' : 'Off'}
          </button>
        </div>
      </div>

      <div class="flex items-center gap-3">
        <label for="anime-frame-scrubber" class="text-[11px] font-mono font-bold shrink-0" style="color: var(--am-ink-2);">
          Frame
        </label>
        <input
          id="anime-frame-scrubber"
          type="range"
          min="0"
          max={Math.max(0, totalPreviewFrames - 1)}
          value={liveFrameState?.frameIndex ?? manualFrame}
          oninput={(e) => {
            playing = false;
            manualFrame = Number((e.currentTarget as HTMLInputElement).value) || 0;
          }}
          class="flex-1 cursor-pointer"
        />
        <span class="text-[11px] font-mono shrink-0" style="color: var(--am-ink-3);">
          {(liveFrameState?.timeSec ?? 0).toFixed(2)}s
        </span>
      </div>
    </div>

    <!-- Rendered MP4 Output Player -->
    {#if activeJob?.status === 'completed' && activeJob.video_url}
      <div class="am-well p-4 space-y-3" data-testid="anime-rendered-video-panel">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 class="text-xs font-extrabold" style="color: var(--am-ink);">Rendered MP4 Output</h4>
            <p class="text-[11px] font-mono" style="color: var(--am-ink-3);">
              Backend: {activeJob.backend || 'CPU'} · Encoder: {activeJob.encoder || 'libx264'}
            </p>
          </div>
          <a
            href={activeJob.video_url}
            download="{activeJob.job_id}.mp4"
            class="btn-3d min-h-[44px] px-3.5 py-2 text-xs font-bold inline-flex items-center"
          >
            Download MP4
          </a>
        </div>
        <!-- svelte-ignore a11y_media_has_caption -->
        <video
          src={activeJob.video_url}
          controls
          class="w-full rounded-[10px] bg-black aspect-video"
        ></video>
      </div>
    {/if}

    <YamanakaAudioStatusPlayer {audioState} {audioLanguage} {dubLanguage} {audioEngine} />
  </section>

  <!-- Generator Controls & Worker Queue -->
  <section class="glass-card-3d p-5 sm:p-6 xl:col-span-5 space-y-5 min-w-0">
    <div class="space-y-1">
      <h3 class="font-display text-lg font-extrabold tracking-tight" style="color: var(--am-ink);">
        2D Anime Render Controls
      </h3>
      <p class="text-xs leading-relaxed" style="color: var(--am-ink-2);">
        Preview immediately in-browser or dispatch the headless Chromium + FFmpeg worker with automatic CPU SwiftShader and libx264 fallback.
      </p>
    </div>

    {#if importedSpec}
      <div class="am-well p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span class="font-semibold" style="color: var(--am-ink);">
          Using imported storyboard: <strong>{importedSpec.title || 'Custom Spec'}</strong>
        </span>
        {#if onClearImportedSpec}
          <button
            type="button"
            onclick={onClearImportedSpec}
            class="underline font-bold cursor-pointer"
            style="color: var(--theme-focus);"
          >
            Detach
          </button>
        {/if}
      </div>
    {/if}

    <div class="space-y-3.5">
      <div class="space-y-1.5">
        <label for="anime-prompt" class="block text-xs font-bold" style="color: var(--am-ink);">
          Episode Prompt
        </label>
        <textarea
          id="anime-prompt"
          rows="3"
          bind:value={prompt}
          data-testid="anime-prompt-input"
          placeholder="Describe the 2D anime scene..."
          class="input-theme w-full px-3 py-2 text-sm leading-relaxed"
        ></textarea>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="space-y-1.5">
          <label for="anime-biome" class="block text-xs font-bold" style="color: var(--am-ink);">Biome</label>
          <select id="anime-biome" bind:value={biome} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
            {#each BIOME_OPTIONS as opt (opt.id)}
              <option value={opt.id}>{opt.label}</option>
            {/each}
          </select>
        </div>

        <div class="space-y-1.5">
          <label for="anime-genre" class="block text-xs font-bold" style="color: var(--am-ink);">Scene Type</label>
          <select id="anime-genre" bind:value={sceneType} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
            {#each SCENE_TYPE_OPTIONS as opt (opt.id)}
              <option value={opt.id}>{opt.label}</option>
            {/each}
          </select>
        </div>

        <div class="space-y-1.5">
          <label for="anime-light" class="block text-xs font-bold" style="color: var(--am-ink);">Lighting</label>
          <select id="anime-light" bind:value={lightingPreset} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
            {#each LIGHTING_OPTIONS as opt (opt.id)}
              <option value={opt.id}>{opt.label}</option>
            {/each}
          </select>
        </div>

        <div class="space-y-1.5">
          <label for="anime-vfx" class="block text-xs font-bold" style="color: var(--am-ink);">VFX Theme</label>
          <select id="anime-vfx" bind:value={vfxTheme} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
            {#each VFX_THEME_OPTIONS as opt (opt.id)}
              <option value={opt.id}>{opt.label}</option>
            {/each}
          </select>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div class="space-y-1.5 sm:col-span-2">
          <label for="anime-res" class="block text-xs font-bold" style="color: var(--am-ink);">Output Resolution</label>
          <select id="anime-res" bind:value={resolutionId} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-mono cursor-pointer">
            {#each ANIME_RESOLUTION_PRESETS as res (res.id)}
              <option value={res.id}>{res.label}</option>
            {/each}
          </select>
        </div>

        <div class="space-y-1.5">
          <label for="anime-shots" class="block text-xs font-bold" style="color: var(--am-ink);">Scenes</label>
          <input
            id="anime-shots"
            type="number"
            min="2"
            max={YAMANAKA_MAX_SHOT_COUNT}
            bind:value={shotCount}
            class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-mono"
          />
        </div>

        <div class="space-y-1.5">
          <label for="anime-duration" class="block text-xs font-bold" style="color: var(--am-ink);">Seconds</label>
          <input
            id="anime-duration"
            type="number"
            min="4"
            max={YAMANAKA_MAX_STUDIO_DURATION_SECONDS}
            bind:value={durationSeconds}
            class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-mono"
          />
        </div>
      </div>

      <YamanakaAudioControls bind:audioLanguage bind:dubLanguage bind:audioEngine bind:voiceMap characters={speakerNames} idPrefix="anime-audio" />

      {#if previewError}
        <div role="alert" class="p-3 rounded-[12px] border badge-status badge-status-danger text-xs font-semibold">
          {previewError}
        </div>
      {/if}

      {#if renderError}
        <div role="alert" class="p-3 rounded-[12px] border badge-status badge-status-danger text-xs font-semibold flex items-center justify-between gap-2">
          <span>{renderError}</span>
          <button type="button" onclick={handleRenderVideo} class="underline font-bold cursor-pointer shrink-0">
            Retry
          </button>
        </div>
      {/if}

      {#if isRendering}
        <div class="am-well p-3.5 space-y-2" role="status">
          <div class="flex items-center justify-between text-xs font-semibold" style="color: var(--am-ink);">
            <span>{renderStageText || 'Rendering video...'}</span>
            <span class="font-mono">{renderProgress}%</span>
          </div>
          <div class="w-full h-2 rounded-full overflow-hidden" style="background: var(--am-line-strong);">
            <div
              class="h-full transition-all duration-300"
              style="width: {renderProgress}%; background: var(--theme-4gradient);"
            ></div>
          </div>
        </div>
      {/if}

      <div class="flex flex-wrap gap-3 pt-1">
        <button
          type="button"
          onclick={handleUpdatePreview}
          disabled={isUpdatingPreview}
          data-testid="anime-update-preview-btn"
          class="btn-3d min-h-[44px] px-4 py-2.5 text-xs font-bold cursor-pointer disabled:opacity-60"
        >
          {isUpdatingPreview ? 'Updating Preview...' : 'Update Live Preview'}
        </button>

        <button
          type="button"
          onclick={handleRenderVideo}
          disabled={isRendering}
          data-testid="anime-render-video-btn"
          class="btn-3d-primary min-h-[44px] px-5 py-2.5 text-xs font-extrabold cursor-pointer disabled:opacity-60"
        >
          {isRendering ? 'Rendering MP4...' : 'Render MP4 Video'}
        </button>
      </div>
    </div>

    <!-- Recent Worker Render Jobs -->
    <div class="pt-4 border-t space-y-3" style="border-color: var(--am-line);">
      <div class="flex items-center justify-between">
        <h4 class="text-xs font-extrabold uppercase tracking-wider" style="color: var(--am-ink-3);">
          Recent Anime Renders
        </h4>
        <button
          type="button"
          onclick={refreshJobs}
          disabled={loadingJobs}
          class="text-xs font-bold underline cursor-pointer"
          style="color: var(--theme-focus);"
        >
          {loadingJobs ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {#if jobsError}
        <p class="text-xs text-status-danger">{jobsError}</p>
      {:else if recentJobs.length === 0}
        <p class="text-xs" style="color: var(--am-ink-3);">
          No MP4 render jobs recorded yet. Click Render MP4 Video to export an episode.
        </p>
      {:else}
        <ul class="space-y-2">
          {#each recentJobs.slice(0, 5) as job (job.job_id)}
            <li class="am-well p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div class="min-w-0">
                <p class="font-bold truncate" style="color: var(--am-ink);">{job.title || job.job_id}</p>
                <p class="text-[11px] font-mono" style="color: var(--am-ink-3);">
                  {job.status} · {job.backend || job.effectiveMode || job.effective_mode || 'CPU'} · {job.encoder || 'libx264'}
                </p>
              </div>
              {#if job.status === 'completed' && job.video_url}
                <button
                  type="button"
                  onclick={() => {
                    activeJob = job;
                    audioState = (job.mix_url || job.audio_url || job.dub_audio_url)
                      ? parseAudioSseProgress({ event: 'job_completed', mix_url: job.mix_url, audio_url: job.audio_url, dub_audio_url: job.dub_audio_url }, null)
                      : null;
                  }}
                  class="btn-3d px-3 py-1.5 text-[11px] font-bold cursor-pointer"
                >
                  Load Video
                </button>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </section>
</div>
