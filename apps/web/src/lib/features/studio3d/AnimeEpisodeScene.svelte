<script lang="ts">
  import { tick } from 'svelte';
  import { useTask, useThrelte } from '@threlte/core';
  import AnimeCameraDirector from './AnimeCameraDirector.svelte';
  import AnimeLightingRig from './AnimeLightingRig.svelte';
  import AnimeEnvironmentStage from './AnimeEnvironmentStage.svelte';
  import AnimeCharacterRig from './AnimeCharacterRig.svelte';
  import AnimeVfxEmitter from './AnimeVfxEmitter.svelte';
  import AnimePostComposer from './AnimePostComposer.svelte';
  import {
    DEFAULT_EPISODE_SPEC,
    evaluateEpisodeFrame,
    type EpisodeFrameState,
    type EpisodeSpec
  } from './threlteEpisodeDirector.ts';

  let {
    spec = DEFAULT_EPISODE_SPEC as EpisodeSpec,
    interactive = false,
    playing = true,
    manualFrameIndex = 0,
    enablePost = true,
    onFrameEvaluated = null as ((state: EpisodeFrameState) => void) | null
  }: {
    spec?: EpisodeSpec;
    interactive?: boolean;
    playing?: boolean;
    manualFrameIndex?: number;
    enablePost?: boolean;
    onFrameEvaluated?: ((state: EpisodeFrameState) => void) | null;
  } = $props();

  const { renderStage, renderer, scene, camera } = useThrelte();

  let frameState = $state<EpisodeFrameState>(evaluateEpisodeFrame(DEFAULT_EPISODE_SPEC, 0, 144, 24));
  let cameraDistance = $state(6);
  let interactiveElapsed = 0;

  let cameraDirectorRef = $state<{ applyCameraFrame: (state: EpisodeFrameState, immediate?: boolean) => number } | null>(null);
  let lightingRigRef = $state<{ applyLighting: (preset: EpisodeFrameState['lightConfig']) => void } | null>(null);
  let environmentStageRef = $state<{ syncOutlineStyle: (preset: EpisodeFrameState['lightConfig'], camDist: number) => void } | null>(null);
  let characterRigRef = $state<{ syncActors: (actors: EpisodeFrameState['actors'], timeSec: number) => void } | null>(null);
  let vfxEmitterRef = $state<{ syncVfx: (state: EpisodeFrameState) => void } | null>(null);
  let postComposerRef = $state<{
    applyPostParams: (bloom: number, focus: number, aperture: number) => void;
    renderPostFrame: (delta: number) => void;
  } | null>(null);

  function syncSubsystems(state: EpisodeFrameState, immediate: boolean): void {
    cameraDistance = cameraDirectorRef?.applyCameraFrame(state, immediate) ?? 6;
    lightingRigRef?.applyLighting(state.lightConfig);
    environmentStageRef?.syncOutlineStyle(state.lightConfig, cameraDistance);
    characterRigRef?.syncActors(state.actors, state.timeSec);
    vfxEmitterRef?.syncVfx(state);
    postComposerRef?.applyPostParams(state.bloomStrength, state.bokehFocus, state.bokehAperture);
  }

  function renderOutput(delta: number): void {
    if (enablePost && postComposerRef) {
      postComposerRef.renderPostFrame(delta);
    } else if (renderer && scene && camera.current) {
      renderer.render(scene, camera.current);
    }
  }

  export async function renderDeterministicFrame(
    frameIndex: number,
    totalFrames: number,
    fps = 24
  ): Promise<EpisodeFrameState> {
    const nextState = evaluateEpisodeFrame(spec, frameIndex, totalFrames, fps);
    frameState = nextState;
    if (onFrameEvaluated) onFrameEvaluated(nextState);
    await tick();
    syncSubsystems(nextState, true);
    renderOutput(1 / Math.max(1, nextState.fps));
    return nextState;
  }

  $effect(() => {
    if (!interactive || playing) return;
    const fps = Number(spec?.fps) > 0 ? Number(spec.fps) : 24;
    const durationSec = Number(spec?.durationSec) > 0 ? Number(spec.durationSec) : 6;
    const total = Math.max(1, Math.round(fps * durationSec));
    const idx = ((Math.round(manualFrameIndex) % total) + total) % total;
    interactiveElapsed = idx / fps;
    const nextState = evaluateEpisodeFrame(spec, idx, total, fps);
    frameState = nextState;
    syncSubsystems(nextState, true);
    if (onFrameEvaluated) onFrameEvaluated(nextState);
  });

  useTask(
    (delta) => {
      if (interactive && playing) {
        const fps = Number(spec?.fps) > 0 ? Number(spec.fps) : 24;
        const durationSec = Number(spec?.durationSec) > 0 ? Number(spec.durationSec) : 6;
        const total = Math.max(1, Math.round(fps * durationSec));
        interactiveElapsed = (interactiveElapsed + Math.min(delta, 0.05)) % durationSec;
        const idx = Math.floor(interactiveElapsed * fps) % total;
        const nextState = evaluateEpisodeFrame(spec, idx, total, fps);
        frameState = nextState;
        syncSubsystems(nextState, false);
        if (onFrameEvaluated) onFrameEvaluated(nextState);
      }
      renderOutput(delta);
    },
    { stage: renderStage, autoInvalidate: false }
  );
</script>

<AnimeCameraDirector bind:this={cameraDirectorRef} {frameState} {interactive} />
<AnimeLightingRig bind:this={lightingRigRef} lightPreset={frameState.lightConfig} />
<AnimeEnvironmentStage
  bind:this={environmentStageRef}
  lightPreset={frameState.lightConfig}
  {cameraDistance}
  skyboxUrl={frameState.skyboxUrl}
  backdropPlates={frameState.backdropPlates}
  cameraX={frameState.cameraPosition[0]}
  cameraY={frameState.cameraPosition[1]}
/>
<AnimeCharacterRig bind:this={characterRigRef} actors={frameState.actors} timeSec={frameState.timeSec} sceneType={frameState.sceneType} />
<AnimeVfxEmitter bind:this={vfxEmitterRef} {frameState} />
{#if enablePost}
  <AnimePostComposer
    bind:this={postComposerRef}
    bloomStrength={frameState.bloomStrength}
    bokehFocus={frameState.bokehFocus}
    bokehAperture={frameState.bokehAperture}
  />
{/if}
