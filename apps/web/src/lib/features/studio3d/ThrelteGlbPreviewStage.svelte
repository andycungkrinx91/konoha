<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { Canvas } from '@threlte/core';
  import * as THREE from 'three';
  import ThrelteGlbPreviewScene from './ThrelteGlbPreviewScene.svelte';

  let {
    glbUrl = '/model.glb',
    backgroundHex = 0xeef2f7,
    width = '100%',
    height = '100%'
  }: {
    glbUrl?: string;
    backgroundHex?: number;
    width?: string;
    height?: string;
  } = $props();

  let activeUrl = $state('/model.glb');
  let mounted = $state(false);
  let sceneRef = $state<{ reloadGlb: (url: string) => void } | null>(null);

  $effect(() => {
    activeUrl = glbUrl || '/model.glb';
  });

  onMount(() => {
    mounted = true;
    if (typeof window !== 'undefined') {
      const win = window as unknown as Record<string, unknown>;
      win.__loadGlb = (url: string) => {
        activeUrl = url || '/model.glb';
        if (sceneRef) sceneRef.reloadGlb(activeUrl);
      };
    }
  });

  onDestroy(() => {
    if (typeof window !== 'undefined') {
      const win = window as unknown as Record<string, unknown>;
      delete win.__loadGlb;
    }
  });
</script>

<div
  class="relative overflow-hidden select-none"
  style="width: {width}; height: {height}; background: #eef2f7;"
  data-testid="threlte-glb-preview-stage"
  data-glb-url={activeUrl}
>
  {#if mounted}
    <div class="w-full h-full">
      <Canvas renderMode="manual" toneMapping={THREE.ACESFilmicToneMapping}>
        <ThrelteGlbPreviewScene bind:this={sceneRef} glbUrl={activeUrl} {backgroundHex} />
      </Canvas>
    </div>
  {/if}
</div>
