<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { Canvas } from '@threlte/core';
  import * as THREE from 'three';
  import AnimeEpisodeScene from './AnimeEpisodeScene.svelte';
  import AnimeCanvasFallbackStage from './AnimeCanvasFallbackStage.svelte';
  import {
    probeClientRenderCapabilities,
    resolveEffectiveClientProfile,
    type ClientRenderCapabilities,
    type ClientRenderMode,
    type EffectiveClientProfile
  } from './renderCapabilities.ts';
  import {
    DEFAULT_EPISODE_SPEC,
    type EpisodeFrameState,
    type EpisodeSpec
  } from './threlteEpisodeDirector.ts';
  import { shouldUseNinjaSpriteStage } from './promptArtRenderer.ts';

  let {
    initialSpec = DEFAULT_EPISODE_SPEC as EpisodeSpec,
    renderMode = 'manual' as 'manual' | 'always',
    renderProfile = 'auto' as ClientRenderMode,
    playing = true,
    frameIndex = 0,
    letterbox = true,
    showHud = false,
    width = '100%',
    height = '100%',
    onFrameEvaluated = null as ((state: EpisodeFrameState) => void) | null,
    onEngineResolved = null as ((profile: EffectiveClientProfile) => void) | null
  }: {
    initialSpec?: EpisodeSpec;
    renderMode?: 'manual' | 'always';
    renderProfile?: ClientRenderMode;
    playing?: boolean;
    frameIndex?: number;
    letterbox?: boolean;
    showHud?: boolean;
    width?: string;
    height?: string;
    onFrameEvaluated?: ((state: EpisodeFrameState) => void) | null;
    onEngineResolved?: ((profile: EffectiveClientProfile) => void) | null;
  } = $props();

  let activeSpec = $state<EpisodeSpec>(DEFAULT_EPISODE_SPEC);
  let lastFrameState = $state<EpisodeFrameState | null>(null);
  let sceneRef = $state<{
    renderDeterministicFrame: (frameIndex: number, totalFrames: number, fps?: number) => Promise<EpisodeFrameState>;
  } | null>(null);
  let canvasStageRef = $state<{
    renderDeterministicFrame: (frameIndex: number, totalFrames?: number, fps?: number) => EpisodeFrameState;
    waitForSourceImagesReady?: (timeoutMs?: number) => Promise<void>;
  } | null>(null);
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

  const resolvedProfile = $derived(resolveEffectiveClientProfile(renderProfile, clientCaps));
  const explicitStage = $derived(
    String(
      (activeSpec as unknown as Record<string, unknown>)?.stage
      ?? (activeSpec?.threlteStage as Record<string, unknown> | undefined)?.engine
      ?? (activeSpec?.threlteStage as Record<string, unknown> | undefined)?.stage
      ?? ''
    ).trim().toLowerCase()
  );
  const hasLlmScenes = $derived(
    Array.isArray(((activeSpec as unknown as Record<string, any>)?.llmArtwork)?.scenes)
      && (((activeSpec as unknown as Record<string, any>).llmArtwork.scenes) as unknown[]).length > 0
  );
  const usePromptArtStage = $derived(
    explicitStage === 'art'
    || (Array.isArray((activeSpec as unknown as Record<string, unknown>)?.sourceImages)
      && ((activeSpec as unknown as Record<string, unknown>).sourceImages as unknown[]).length > 0)
    || hasLlmScenes
    || !shouldUseNinjaSpriteStage(
      String(((activeSpec as unknown as Record<string, unknown>)?.prompt) || activeSpec?.title || ''),
      String(
        ((activeSpec as unknown as Record<string, unknown>)?.stylePreset)
        || ((activeSpec as unknown as Record<string, unknown>)?.preset)
        || ''
      ) || null,
      explicitStage || null,
      { sceneType: String(activeSpec?.sceneType || ''), characters: activeSpec?.characters }
    )
  );
  const useCpuCanvas = $derived(
    usePromptArtStage || (renderMode === 'always' && resolvedProfile.effectiveEngine === 'canvas-2d-cpu')
  );
  const enablePost = $derived(
    renderMode === 'manual' ? true : resolvedProfile.enablePostProcessing
  );
  const effectiveDpr = $derived(
    renderMode === 'manual' ? undefined : resolvedProfile.dpr
  );

  $effect(() => {
    activeSpec = initialSpec || DEFAULT_EPISODE_SPEC;
  });

  $effect(() => {
    if (mounted && onEngineResolved) {
      onEngineResolved(resolvedProfile);
    }
  });

  const showLetterbox = $derived(typeof activeSpec?.letterbox === 'boolean' ? (activeSpec.letterbox && letterbox) : letterbox);
  const showImpactFlash = $derived(Boolean(lastFrameState?.impactFlash));
  const activeSubtitle = $derived(
    lastFrameState?.activeSubtitle?.text ? lastFrameState.activeSubtitle : null
  );

  function waitForSceneReady(timeoutMs = 5000): Promise<void> {
    if (useCpuCanvas ? canvasStageRef : sceneRef) return Promise.resolve();
    return new Promise((resolve) => {
      const deadline = Date.now() + timeoutMs;
      const poll = () => {
        if ((useCpuCanvas ? canvasStageRef : sceneRef) || Date.now() >= deadline) {
          resolve();
          return;
        }
        requestAnimationFrame(poll);
      };
      requestAnimationFrame(poll);
    });
  }

  onMount(() => {
    clientCaps = probeClientRenderCapabilities();
    mounted = true;
    if (typeof window !== 'undefined') {
      const win = window as unknown as Record<string, unknown>;
      win.__loadEpisodeSpec = (nextSpec: EpisodeSpec) => {
        activeSpec = nextSpec && typeof nextSpec === 'object' ? nextSpec : DEFAULT_EPISODE_SPEC;
        return { ok: true, id: activeSpec.id || 'episode', shots: activeSpec.shots?.length || 0 };
      };
      win.__renderFrame = async (frameIndex: number, totalFrames: number, fps = 24) => {
        await waitForSceneReady();
        if (useCpuCanvas && canvasStageRef?.waitForSourceImagesReady) {
          await canvasStageRef.waitForSourceImagesReady();
        }
        const evaluated = useCpuCanvas
          ? (canvasStageRef ? canvasStageRef.renderDeterministicFrame(frameIndex, totalFrames, fps) : null)
          : (sceneRef ? await sceneRef.renderDeterministicFrame(frameIndex, totalFrames, fps) : null);
        if (evaluated) {
          lastFrameState = evaluated;
        }
        return {
          frame: evaluated?.frameIndex ?? frameIndex,
          ready: true,
          shotId: evaluated?.shotId ?? '',
          sceneType: evaluated?.sceneType ?? '',
          vfxTheme: evaluated?.vfxTheme ?? 'ambient',
          timeSec: evaluated?.timeSec ?? 0,
          impactFlash: Boolean(evaluated?.impactFlash),
          activeSubtitle: evaluated?.activeSubtitle ?? null
        };
      };
    }
  });

  onDestroy(() => {
    if (typeof window !== 'undefined') {
      const win = window as unknown as Record<string, unknown>;
      delete win.__loadEpisodeSpec;
      delete win.__renderFrame;
    }
  });
</script>

<div
  class="relative overflow-hidden bg-black select-none"
  style="width: {width}; height: {height};"
  data-testid="anime-episode-stage"
  data-render-mode={renderMode}
  data-render-engine={useCpuCanvas ? 'canvas-2d-cpu' : resolvedProfile.effectiveEngine}
  data-shot-id={lastFrameState?.shotId || ''}
  data-scene-type={lastFrameState?.sceneType || ''}
  data-vfx-theme={lastFrameState?.vfxTheme || ''}
  data-frame-index={String(lastFrameState?.frameIndex ?? 0)}
>
  {#if mounted}
    {#if useCpuCanvas}
      <AnimeCanvasFallbackStage
        bind:this={canvasStageRef}
        spec={activeSpec}
        playing={renderMode === 'always' ? playing : false}
        {frameIndex}
        letterbox={showLetterbox}
        {showHud}
        width="100%"
        height="100%"
        onFrameEvaluated={(st) => {
          lastFrameState = st;
          if (onFrameEvaluated) onFrameEvaluated(st);
        }}
      />
    {:else}
      <div class="w-full h-full">
        <Canvas {renderMode} dpr={effectiveDpr} toneMapping={THREE.ACESFilmicToneMapping}>
          <AnimeEpisodeScene
            bind:this={sceneRef}
            spec={activeSpec}
            interactive={renderMode === 'always'}
            {playing}
            manualFrameIndex={frameIndex}
            {enablePost}
            onFrameEvaluated={(st) => {
              lastFrameState = st;
              if (onFrameEvaluated) onFrameEvaluated(st);
            }}
          />
        </Canvas>
      </div>
    {/if}
  {/if}

  {#if showLetterbox && !useCpuCanvas}
    <div
      class="pointer-events-none absolute inset-x-0 top-0 z-20 bg-black"
      style="height: 11.5%;"
      aria-hidden="true"
      data-testid="episode-letterbox-top"
    ></div>
    <div
      class="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-black"
      style="height: 11.5%;"
      aria-hidden="true"
      data-testid="episode-letterbox-bottom"
    ></div>
  {/if}

  {#if showImpactFlash && !useCpuCanvas}
    <div
      class="pointer-events-none absolute inset-0 z-30 mix-blend-difference"
      style="background-color: #ffffff;"
      aria-hidden="true"
      data-testid="episode-impact-flash"
    ></div>
  {/if}

  {#if activeSubtitle && !useCpuCanvas}
    <div
      class="pointer-events-none absolute inset-x-0 z-30 flex justify-center px-6"
      style="bottom: {showLetterbox ? '13.5%' : '4%'};"
      data-testid="episode-subtitle"
    >
      <div class="max-w-[82%] rounded-[6px] bg-black/75 px-4 py-2 text-center shadow-lg border border-white/15">
        {#if activeSubtitle.speaker}
          <span
            class="block text-[11px] font-bold uppercase tracking-wider"
            style="color: color-mix(in srgb, var(--theme-warning, #f5c232) 35%, #fef08a);"
          >
            {activeSubtitle.speaker}
          </span>
        {/if}
        <span class="block text-[15px] sm:text-[17px] leading-snug font-semibold text-white">
          {activeSubtitle.text}
        </span>
      </div>
    </div>
  {/if}

  {#if showHud && lastFrameState && !useCpuCanvas}
    <div
      class="pointer-events-none absolute bottom-3 left-3 z-40 px-2.5 py-1 rounded-[4px] bg-black/70 text-white text-[11px] font-mono"
      data-testid="episode-hud"
    >
      {lastFrameState.shotId} · f{lastFrameState.frameIndex}/{lastFrameState.totalFrames} · {lastFrameState.lightingPreset} · {lastFrameState.timeSec.toFixed(2)}s
    </div>
  {/if}
</div>
