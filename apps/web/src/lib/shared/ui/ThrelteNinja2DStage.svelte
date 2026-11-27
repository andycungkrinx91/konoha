<script lang="ts">
  import { onMount } from 'svelte';
  import { Canvas } from '@threlte/core';
  import * as THREE from 'three';
  import { observeReducedMotion } from '#lib/shared/motion/index.ts';
  import { themeState } from '#lib/state/themeState.svelte.ts';
  import { getNinjaBySlug, type AnimeMotionMode, type NinjaProfile } from './ninjaRoster.ts';
  import { normalizeMotionMode } from './ninjaKinematics.ts';
  import ThrelteNinja2DScene from './ThrelteNinja2DScene.svelte';

  let {
    ninja = getNinjaBySlug('sannin') as NinjaProfile,
    mode = 'idle' as AnimeMotionMode,
    height = '210px',
    showControls = false,
    compact = false,
    onModeChange = null as ((m: AnimeMotionMode) => void) | null
  }: {
    ninja?: NinjaProfile;
    mode?: AnimeMotionMode;
    height?: string;
    showControls?: boolean;
    compact?: boolean;
    onModeChange?: ((m: AnimeMotionMode) => void) | null;
  } = $props();

  const MOTION_TABS: Array<{ id: 'idle' | 'run' | 'jump' | 'combat'; label: string }> = [
    { id: 'idle', label: 'Idle' },
    { id: 'run', label: 'Run' },
    { id: 'jump', label: 'Jump' },
    { id: 'combat', label: 'Dash' }
  ];

  let internalMode = $state<AnimeMotionMode>('idle');
  let manualOverride = $state(false);
  let lastNinjaId = $state('');
  let reducedMotion = $state(false);
  let pointerX = $state(0);
  let pointerY = $state(0);
  let mounted = $state(false);
  let webglAvailable = $state(true);
  let livePhase = $state('Breathing');

  $effect(() => {
    const nextId = ninja?.id || '';
    if (nextId && nextId !== lastNinjaId) {
      lastNinjaId = nextId;
      manualOverride = false;
    }
  });

  $effect(() => {
    if (!manualOverride) {
      internalMode = mode;
    }
  });

  const activeMode = $derived<'idle' | 'run' | 'jump' | 'combat'>(
    normalizeMotionMode(manualOverride ? internalMode : mode)
  );
  const accentHex = $derived(themeState.currentRasengan?.[1] || '#38bdf8');
  const fallbackSpriteSrc = $derived(
    activeMode === 'combat'
      ? ninja.workSrc
      : activeMode === 'jump'
        ? ninja.jumpSrc
        : activeMode === 'run'
          ? ninja.walkSrc
          : ninja.frontSrc
  );

  function selectMode(next: 'idle' | 'run' | 'jump' | 'combat') {
    manualOverride = true;
    internalMode = next;
    if (onModeChange) onModeChange(next);
  }

  function handlePointerMove(e: PointerEvent) {
    if (reducedMotion) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    pointerX = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
    pointerY = -(((e.clientY - rect.top) / rect.height - 0.5) * 2);
  }

  function handlePointerLeave() {
    pointerX = 0;
    pointerY = 0;
  }

  onMount(() => {
    mounted = true;
    const stopReduced = observeReducedMotion((v: boolean) => { reducedMotion = v; });
    try {
      const testCanvas = document.createElement('canvas');
      const gl = testCanvas.getContext('webgl2') || testCanvas.getContext('webgl');
      webglAvailable = Boolean(gl);
    } catch (_) {
      webglAvailable = false;
    }
    return () => stopReduced();
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="relative w-full rounded-[14px] border overflow-hidden select-none theme-bg-surface"
  style="height: {height}; border-color: {activeMode === 'combat' ? 'var(--theme-grad-1)' : 'var(--color-border)'};"
  data-testid="threlte-ninja-2d-stage"
  data-ninja-id={ninja.id}
  data-threlte-mode={activeMode}
  data-threlte-phase={livePhase}
  onpointermove={handlePointerMove}
  onpointerleave={handlePointerLeave}
>
  <div
    class="pointer-events-none absolute inset-0 opacity-25"
    style="background: radial-gradient(circle at 50% 58%, var(--theme-grad-1), transparent 70%);"
    aria-hidden="true"
  ></div>

  {#if mounted && webglAvailable}
    <div class="relative z-10 w-full h-full">
      <Canvas toneMapping={THREE.NoToneMapping}>
        <ThrelteNinja2DScene
          {ninja}
          mode={activeMode}
          {pointerX}
          {pointerY}
          {reducedMotion}
          {accentHex}
          onPhaseChange={(phase) => { livePhase = phase; }}
        />
      </Canvas>
    </div>
  {:else}
    <div class="relative z-10 w-full h-full flex items-center justify-center p-2">
      <img
        src={fallbackSpriteSrc}
        alt="{ninja.name} 2D anime character"
        class="h-full w-auto object-contain ninja-float-kinetic drop-shadow-[0_8px_14px_rgba(0,0,0,0.4)]"
      />
    </div>
  {/if}

  {#if !compact}
    <div class="absolute top-2 left-2 z-20 px-2 py-0.5 rounded-[5px] border text-[9.5px] font-mono font-bold uppercase tracking-wider glass-frost" style="border-color: var(--color-border); color: var(--color-primary);">
      Threlte 2D · {activeMode} · {livePhase}
    </div>
  {/if}

  {#if showControls}
    <div class="absolute bottom-2 inset-x-2 z-20 flex items-center justify-center gap-1">
      {#each MOTION_TABS as tab (tab.id)}
        <button
          type="button"
          onclick={() => selectMode(tab.id)}
          data-testid="threlte-mode-{tab.id}"
          class="px-2 py-0.5 rounded-[4px] border text-[10px] font-bold cursor-pointer transition-all {activeMode === tab.id ? 'text-white' : 'theme-bg-surface'}"
          style={activeMode === tab.id
            ? 'background: var(--theme-4gradient); border-color: transparent;'
            : 'border-color: var(--color-border); color: var(--color-text-muted);'}
        >
          {tab.label}
        </button>
      {/each}
    </div>
  {/if}
</div>
