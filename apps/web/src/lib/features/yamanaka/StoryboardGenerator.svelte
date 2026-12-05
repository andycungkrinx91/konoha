<script lang="ts">
  import { toast } from '#lib/state/toast.svelte.ts';
  import Canvas2DArtStage from './Canvas2DArtStage.svelte';
  import YamanakaAudioControls from './YamanakaAudioControls.svelte';
  import { analyzePromptVisuals } from '#lib/features/studio3d/promptArtAnalyzer.ts';
  import { resolveCharacterDisplayList } from '#lib/features/studio3d/threlteEpisodeAssets.ts';
  import type { EpisodeSpec } from '#lib/features/studio3d/threlteEpisodeDirector.ts';
  import {
    YAMANAKA_MAX_SHOT_COUNT,
    YAMANAKA_MAX_STUDIO_DURATION_SECONDS,
    BIOME_OPTIONS,
    LIGHTING_OPTIONS,
    SAMPLE_STORY_BRIEFS,
    SCENE_TYPE_OPTIONS,
    VFX_THEME_OPTIONS,
    generateStoryboard,
    normalizeCompiledPanels,
    resolveAudioPayloadFields,
    type StoryboardPanelItem,
    type YamanakaAudioEngine,
    type YamanakaAudioLanguage,
    type YamanakaDubLanguage,
    type YamanakaPresetConfig
  } from './yamanakaClient.ts';

  let {
    selectedPreset = null as YamanakaPresetConfig['id'] | null,
    onSendToAnime = null as ((spec: EpisodeSpec & Record<string, unknown>, panels: StoryboardPanelItem[]) => void) | null
  }: {
    selectedPreset?: YamanakaPresetConfig['id'] | null;
    onSendToAnime?: ((spec: EpisodeSpec & Record<string, unknown>, panels: StoryboardPanelItem[]) => void) | null;
  } = $props();

  let title = $state('');
  let prompt = $state('');
  let biome = $state('village_bridge');
  let sceneType = $state('dialogue');
  let lightingPreset = $state('anime-cel');
  let vfxTheme = $state('petals');
  let durationSeconds = $state(8);
  let fps = $state(24);
  let shotCount = $state(4);

  let isCompiling = $state(false);
  let compileError = $state('');
  let compiledSpec = $state<(EpisodeSpec & Record<string, unknown>) | null>(null);
  let compiledPanels = $state<StoryboardPanelItem[]>([]);
  let copiedJson = $state(false);
  let audioLanguage = $state<YamanakaAudioLanguage>('en');
  let dubLanguage = $state<YamanakaDubLanguage>('none');
  let audioEngine = $state<YamanakaAudioEngine>('edge-tts');
  let voiceMap = $state<Record<string, string>>({});

  const castNames = $derived.by(() => {
    if (!compiledSpec || !Array.isArray(compiledSpec.characters)) return [];
    const promptText = String(compiledSpec.prompt || compiledSpec.title || prompt);
    return resolveCharacterDisplayList(compiledSpec.characters, promptText).names;
  });

  function applySampleBrief(sample: (typeof SAMPLE_STORY_BRIEFS)[number]): void {
    title = sample.title;
    prompt = sample.prompt;
    biome = sample.biome;
    sceneType = sample.sceneType;
    lightingPreset = sample.lightingPreset;
    vfxTheme = sample.vfxTheme;
    compileError = '';
  }

  async function handleCompileStoryboard(): Promise<void> {
    if (isCompiling) return;
    if (!prompt.trim()) {
      compileError = 'Enter a story prompt before compiling a storyboard.';
      return;
    }

    isCompiling = true;
    compileError = '';
    copiedJson = false;

    try {
      const effectivePreset = selectedPreset === 'product_shot'
        && analyzePromptVisuals(prompt.trim(), selectedPreset).category === 'character'
        ? 'character'
        : selectedPreset;
      const res = await generateStoryboard({
        prompt: prompt.trim(),
        ...(effectivePreset ? { preset: effectivePreset } : {}),
        title: title.trim() || undefined,
        biome,
        sceneType,
        lightingPreset,
        vfxTheme,
        durationSeconds: Math.max(4, Math.min(YAMANAKA_MAX_STUDIO_DURATION_SECONDS, Number(durationSeconds) || 8)),
        fps: Number(fps),
        shotCount: Math.max(2, Math.min(YAMANAKA_MAX_SHOT_COUNT, Number(shotCount) || 4)),
        ...resolveAudioPayloadFields({ audioLanguage, dubLanguage, voiceMap, audioEngine })
      });
      compiledSpec = {
        ...res.spec,
        ...resolveAudioPayloadFields({ audioLanguage, dubLanguage, voiceMap, audioEngine })
      };
      compiledPanels = normalizeCompiledPanels(res.panels, compiledSpec);
      toast.success(`Compiled ${compiledPanels.length} storyboard panels.`);
    } catch (err) {
      compileError = err instanceof Error ? err.message : String(err);
      toast.error('Storyboard compile failed: ' + compileError);
    } finally {
      isCompiling = false;
    }
  }

  function handleReset(): void {
    title = '';
    prompt = '';
    compileError = '';
    compiledSpec = null;
    compiledPanels = [];
    copiedJson = false;
  }

  async function handleCopySpecJson(): Promise<void> {
    if (!compiledSpec || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(compiledSpec, null, 2));
      copiedJson = true;
      toast.success('Copied AnimeStorySpec JSON to clipboard.');
    } catch (err) {
      toast.error('Could not copy JSON: ' + (err instanceof Error ? err.message : String(err)));
    }
  }

  function handleExportJsonFile(): void {
    if (!compiledSpec || typeof document === 'undefined') return;
    const blob = new Blob([JSON.stringify(compiledSpec, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeName = String(compiledSpec.title || 'yamanaka-storyboard')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'yamanaka-storyboard';
    link.href = url;
    link.download = `${safeName}.storyspec.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function handleSendToAnime(): void {
    if (!compiledSpec || !onSendToAnime) return;
    onSendToAnime(compiledSpec, compiledPanels);
  }
</script>

<div class="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start" data-testid="yamanaka-storyboard-workspace">
  <!-- Brief & Shot Director Form -->
  <section class="glass-card-3d p-5 sm:p-6 xl:col-span-5 space-y-5 min-w-0">
    <div class="space-y-1">
      <h3 class="font-display text-lg font-extrabold tracking-tight" style="color: var(--am-ink);">
        Storyboard Brief
      </h3>
      <p class="text-xs leading-relaxed" style="color: var(--am-ink-2);">
        Compile a deterministic AnimeStorySpec sequence with camera pacing, lighting cues, and shot frames. Thumbnails render on pure CPU 2D Canvas so integrated GPUs stay cool.
      </p>
    </div>

    <!-- Sample briefs -->
    <div class="space-y-2">
      <span class="block text-[11px] font-bold uppercase tracking-wider" style="color: var(--am-ink-3);">
        Load a starter scene
      </span>
      <div class="flex flex-wrap gap-2">
        {#each SAMPLE_STORY_BRIEFS as sample (sample.label)}
          <button
            type="button"
            onclick={() => applySampleBrief(sample)}
            class="btn-3d min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer"
          >
            {sample.label}
          </button>
        {/each}
      </div>
    </div>

    <form
      class="space-y-4"
      onsubmit={(e) => {
        e.preventDefault();
        handleCompileStoryboard();
      }}
    >
      <div class="space-y-1.5">
        <label for="sb-title" class="block text-xs font-bold" style="color: var(--am-ink);">
          Episode Title (optional)
        </label>
        <input
          id="sb-title"
          type="text"
          bind:value={title}
          placeholder="Your storyboard title"
          class="input-theme w-full min-h-[44px] px-3 py-2 text-sm"
        />
      </div>

      <div class="space-y-1.5">
        <label for="sb-prompt" class="block text-xs font-bold" style="color: var(--am-ink);">
          Scene Prompt
        </label>
        <textarea
          id="sb-prompt"
          rows="4"
          bind:value={prompt}
          placeholder="Describe characters, location, mood, and key action beats..."
          data-testid="storyboard-prompt-input"
          class="input-theme w-full px-3 py-2.5 text-sm leading-relaxed"
        ></textarea>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
        <div class="space-y-1.5">
          <label for="sb-biome" class="block text-xs font-bold" style="color: var(--am-ink);">Biome</label>
          <select id="sb-biome" bind:value={biome} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
            {#each BIOME_OPTIONS as opt (opt.id)}
              <option value={opt.id}>{opt.label}</option>
            {/each}
          </select>
        </div>

        <div class="space-y-1.5">
          <label for="sb-genre" class="block text-xs font-bold" style="color: var(--am-ink);">Scene Genre</label>
          <select id="sb-genre" bind:value={sceneType} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
            {#each SCENE_TYPE_OPTIONS as opt (opt.id)}
              <option value={opt.id}>{opt.label}</option>
            {/each}
          </select>
        </div>

        <div class="space-y-1.5">
          <label for="sb-light" class="block text-xs font-bold" style="color: var(--am-ink);">Lighting Preset</label>
          <select id="sb-light" bind:value={lightingPreset} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
            {#each LIGHTING_OPTIONS as opt (opt.id)}
              <option value={opt.id}>{opt.label}</option>
            {/each}
          </select>
        </div>

        <div class="space-y-1.5">
          <label for="sb-vfx" class="block text-xs font-bold" style="color: var(--am-ink);">Atmosphere VFX</label>
          <select id="sb-vfx" bind:value={vfxTheme} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-semibold cursor-pointer">
            {#each VFX_THEME_OPTIONS as opt (opt.id)}
              <option value={opt.id}>{opt.label}</option>
            {/each}
          </select>
        </div>
      </div>

      <div class="grid grid-cols-3 gap-3">
        <div class="space-y-1.5">
          <label for="sb-duration" class="block text-xs font-bold" style="color: var(--am-ink);">Duration (s)</label>
          <input
            id="sb-duration"
            type="number"
            min="4"
            max={YAMANAKA_MAX_STUDIO_DURATION_SECONDS}
            bind:value={durationSeconds}
            class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-mono"
          />
        </div>
        <div class="space-y-1.5">
          <label for="sb-shots" class="block text-xs font-bold" style="color: var(--am-ink);">Shots</label>
          <input
            id="sb-shots"
            type="number"
            min="2"
            max={YAMANAKA_MAX_SHOT_COUNT}
            bind:value={shotCount}
            class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-mono"
          />
        </div>
        <div class="space-y-1.5">
          <label for="sb-fps" class="block text-xs font-bold" style="color: var(--am-ink);">FPS</label>
          <select id="sb-fps" bind:value={fps} class="input-theme w-full min-h-[44px] px-3 py-2 text-xs font-mono cursor-pointer">
            <option value={12}>12 fps</option>
            <option value={24}>24 fps</option>
          </select>
        </div>
      </div>

      <YamanakaAudioControls bind:audioLanguage bind:dubLanguage bind:audioEngine bind:voiceMap characters={castNames.length > 1 ? castNames : []} idPrefix="sb-audio" />

      {#if compileError}
        <div role="alert" class="p-3.5 rounded-[12px] border badge-status badge-status-danger text-xs font-semibold flex items-center justify-between gap-3">
          <span>{compileError}</span>
          <button type="button" onclick={handleCompileStoryboard} class="underline font-bold cursor-pointer shrink-0">
            Retry
          </button>
        </div>
      {/if}

      <div class="flex flex-wrap items-center gap-3 pt-1">
        <button
          type="submit"
          disabled={isCompiling}
          data-testid="storyboard-generate-btn"
          class="btn-3d-primary min-h-[44px] px-5 py-2.5 text-xs font-extrabold cursor-pointer disabled:opacity-60"
        >
          {isCompiling ? 'Compiling Storyboard...' : 'Generate Storyboard'}
        </button>

        <button
          type="button"
          onclick={handleReset}
          disabled={isCompiling}
          class="btn-3d min-h-[44px] px-4 py-2.5 text-xs font-bold cursor-pointer"
        >
          Clear
        </button>
      </div>
    </form>
  </section>

  <!-- Compiled Shot Panels -->
  <section class="glass-card-3d p-5 sm:p-6 xl:col-span-7 space-y-5 min-w-0">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="space-y-1 min-w-0">
        <h3 class="font-display text-lg font-extrabold tracking-tight" style="color: var(--am-ink);">
          {compiledSpec?.title || 'Compiled Shot Panels'}
        </h3>
        <p class="text-xs" style="color: var(--am-ink-2);">
          {#if compiledPanels.length > 0}
            {compiledPanels.length} shots across {Number(compiledSpec?.totalFrames || 0)} frames at {Number(compiledSpec?.fps || fps)} fps.
          {:else}
            Review framing, dialogue cues, and camera transitions before animating.
          {/if}
        </p>
      </div>

      {#if compiledSpec}
        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onclick={handleCopySpecJson}
            class="btn-3d min-h-[44px] px-3 py-2 text-xs font-bold cursor-pointer"
          >
            {copiedJson ? 'Copied JSON' : 'Copy Spec JSON'}
          </button>
          <button
            type="button"
            onclick={handleExportJsonFile}
            class="btn-3d min-h-[44px] px-3 py-2 text-xs font-bold cursor-pointer"
          >
            Export JSON
          </button>
          {#if onSendToAnime}
            <button
              type="button"
              onclick={handleSendToAnime}
              data-testid="storyboard-send-to-anime"
              class="btn-3d-primary min-h-[44px] px-4 py-2 text-xs font-extrabold cursor-pointer"
            >
              Open in 2D Anime Generator
            </button>
          {/if}
        </div>
      {/if}
    </div>

    {#if isCompiling}
      <div class="am-well p-8 flex flex-col items-center justify-center gap-3 text-center" role="status">
        <div class="w-8 h-8 border-2 border-t-transparent rounded-full animate-spin" style="border-color: var(--theme-focus); border-top-color: transparent;"></div>
        <p class="text-xs font-semibold" style="color: var(--am-ink-2);">
          Compiling AnimeStorySpec shots, character cues, and camera rails...
        </p>
      </div>
    {:else if compiledPanels.length === 0}
      <div class="am-well p-8 text-center space-y-3" data-testid="storyboard-empty-state">
        <p class="text-sm font-bold" style="color: var(--am-ink);">
          No storyboard compiled yet
        </p>
        <p class="text-xs max-w-md mx-auto leading-relaxed" style="color: var(--am-ink-2);">
          Write a scene prompt on the left or pick a starter brief, then select Generate Storyboard to inspect every shot panel.
        </p>
      </div>
    {:else}
      {#if castNames.length > 0}
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="font-bold" style="color: var(--am-ink-3);">Cast:</span>
          {#each castNames as actorName (actorName)}
            <span class="am-well-pill px-2.5 py-1 font-mono text-[11px] font-semibold" style="color: var(--am-ink);">
              {actorName}
            </span>
          {/each}
        </div>
      {/if}

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4" data-testid="storyboard-panels-grid">
        {#each compiledPanels as panel, idx (panel.shotId)}
          {@const llmScenes = Array.isArray((compiledSpec as Record<string, any>)?.llmArtwork?.scenes) ? ((compiledSpec as Record<string, any>).llmArtwork.scenes as Array<{ svg?: string; layers?: Record<string, string> }>) : []}
          {@const matchedScene = llmScenes[idx] || null}
          <article class="am-well p-3.5 space-y-3 min-w-0">
            <div class="aspect-video w-full rounded-[10px] overflow-hidden border" style="border-color: var(--am-line-strong);">
              <Canvas2DArtStage
                prompt={String(compiledSpec?.prompt || compiledSpec?.title || prompt)}
                presetId={String(compiledSpec?.stylePreset || selectedPreset || '') || null}
                shotIndex={idx}
                shotName={panel.name}
                sceneType={panel.sceneType}
                biome={panel.biome || String(compiledSpec?.biome || '')}
                lightingPreset={panel.light}
                cameraAngle={panel.cameraAngle || ''}
                actionBeat={panel.actionBeat || panel.caption || ''}
                shotPose={panel.pose || ''}
                shotExpression={panel.expression || ''}
                svgMarkup={panel.svg || matchedScene?.svg || null}
                svgLayers={panel.layers || matchedScene?.layers || null}
                specCharacters={compiledSpec?.characters}
                width="100%"
                height="100%"
              />
            </div>

            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <h4 class="text-xs font-extrabold truncate" style="color: var(--am-ink);">
                  Shot {idx + 1}: {panel.name}
                </h4>
                <p class="text-[11px] font-mono" style="color: var(--am-ink-3);">
                  {panel.startSec.toFixed(1)}s to {panel.endSec.toFixed(1)}s (f{panel.startFrame}-f{panel.endFrame})
                </p>
                {#if panel.caption}
                  <p class="text-[11px] leading-snug mt-1" style="color: var(--am-ink-2);">
                    {panel.caption}
                  </p>
                {/if}
              </div>
              <span class="px-2 py-0.5 rounded-[6px] text-[10px] font-mono font-bold border shrink-0" style="border-color: var(--am-line-strong); color: var(--am-ink-2);">
                {panel.light}
              </span>
            </div>

            <div class="flex flex-wrap gap-1.5 text-[10.5px] font-mono" style="color: var(--am-ink-2);">
              <span class="px-2 py-0.5 rounded theme-bg-muted">{panel.sceneType}</span>
              <span class="px-2 py-0.5 rounded theme-bg-muted">vfx: {panel.vfxTheme}</span>
            </div>

            {#if panel.subtitleText}
              <p class="text-xs leading-snug pt-1 border-t" style="border-color: var(--am-line); color: var(--am-ink-2);">
                {#if panel.speaker}
                  <strong style="color: var(--am-ink);">{panel.speaker}:</strong>
                {/if}
                {panel.subtitleText}
              </p>
            {/if}
          </article>
        {/each}
      </div>
    {/if}
  </section>
</div>
