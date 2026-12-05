<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { useThrelte } from '@threlte/core';
  import * as THREE from 'three';
  import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
  import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
  import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
  import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
  import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

  let {
    bloomStrength = 0.46,
    bokehFocus = 5.8,
    bokehAperture = 0.00028
  }: {
    bloomStrength?: number;
    bokehFocus?: number;
    bokehAperture?: number;
  } = $props();

  const { renderer, scene, camera, size, renderStage, autoRender } = useThrelte();

  let composer: EffectComposer | null = null;
  let bloomPass: UnrealBloomPass | null = null;
  let bokehPass: BokehPass | null = null;
  let prevAutoRender = true;
  let hasTakenOwnership = false;

  export function applyPostParams(bloom: number, focus: number, aperture: number): void {
    if (bloomPass) {
      bloomPass.strength = bloom;
    }
    if (bokehPass && bokehPass.uniforms) {
      const uniforms = bokehPass.uniforms as Record<string, { value: number } | undefined>;
      if (uniforms.focus) uniforms.focus.value = focus;
      if (uniforms.aperture) uniforms.aperture.value = aperture;
    }
  }

  export function renderPostFrame(delta: number): void {
    if (composer) {
      composer.render(delta);
    } else if (renderer && scene && camera.current) {
      renderer.render(scene, camera.current);
    }
  }

  $effect(() => {
    const currentCam = camera.current;
    if (!renderer || !scene || !currentCam || !renderStage) return;

    const initialSize = untrack(() => size.current);
    const w = Math.max(1, initialSize.width || 1280);
    const h = Math.max(1, initialSize.height || 720);
    const initialBloom = untrack(() => bloomStrength);
    const initialFocus = untrack(() => bokehFocus);
    const initialAperture = untrack(() => bokehAperture);

    if (!hasTakenOwnership) {
      prevAutoRender = untrack(() => autoRender.current);
      hasTakenOwnership = true;
    }
    autoRender.set(false);

    const nextComposer = new EffectComposer(renderer);
    nextComposer.setSize(w, h);
    const renderPass = new RenderPass(scene, currentCam);
    const nextBloom = new UnrealBloomPass(new THREE.Vector2(w, h), initialBloom, 0.42, 0.92);
    const nextBokeh = new BokehPass(scene, currentCam, {
      focus: initialFocus,
      aperture: initialAperture,
      maxblur: 0.006
    });
    const outputPass = new OutputPass();

    nextComposer.addPass(renderPass);
    nextComposer.addPass(nextBloom);
    nextComposer.addPass(nextBokeh);
    nextComposer.addPass(outputPass);

    composer = nextComposer;
    bloomPass = nextBloom;
    bokehPass = nextBokeh;

    return () => {
      nextComposer.dispose();
      if (composer === nextComposer) {
        composer = null;
        bloomPass = null;
        bokehPass = null;
      }
    };
  });

  $effect(() => {
    const w = Math.max(1, size.current.width || 1280);
    const h = Math.max(1, size.current.height || 720);
    if (composer) composer.setSize(w, h);
  });

  $effect(() => {
    applyPostParams(bloomStrength, bokehFocus, bokehAperture);
  });

  onDestroy(() => {
    if (hasTakenOwnership) {
      autoRender.set(prevAutoRender);
      hasTakenOwnership = false;
    }
    if (composer) {
      composer.dispose();
      composer = null;
      bloomPass = null;
      bokehPass = null;
    }
  });
</script>
