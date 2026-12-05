<script lang="ts">
  /**
   * Pure 2D Canvas stage for Yamanaka 2D Studio.
   * Zero Three.js or WebGL dependencies: renders prompt-driven 2D art and uploaded
   * product photos directly onto an HTML5 2D canvas.
   */
  import { onDestroy, onMount } from 'svelte';
  import { observeReducedMotion } from '#lib/shared/motion/index.ts';
  import {
    analyzePromptVisuals,
    renderPromptArtToCanvas,
    type PromptVisualPlan
  } from '#lib/features/studio3d/promptArtRenderer.ts';
  import { mapLightHintToPresetId } from '#lib/features/studio3d/threlteEpisodeAssets.ts';
  import {
    extractSvgDepthLayers,
    isLowDetailPrimitiveSvg,
    type ParallaxLayerRole,
    type SvgLayerInput
  } from '#lib/features/studio3d/animeLayeredMotion.ts';

  let {
    prompt = 'Studio product composition',
    presetId = 'product_shot' as string | null,
    modelId = 'konoha-2d-studio-v1' as string | null,
    shotIndex = 0,
    shotName = '',
    sceneType = '',
    biome = '',
    lightingPreset = '',
    cameraAngle = '',
    actionBeat = '',
    shotPose = '',
    shotExpression = '',
    sourceImageUrl = null as string | null,
    sourceImageLabel = '',
    svgMarkup = null as string | null,
    svgLayers = null as SvgLayerInput | null,
    specCharacters = undefined as Array<Record<string, unknown> | string> | undefined,
    animate = false,
    width = '100%',
    height = '100%'
  }: {
    prompt?: string;
    presetId?: string | null;
    modelId?: string | null;
    shotIndex?: number;
    shotName?: string;
    sceneType?: string;
    biome?: string;
    lightingPreset?: string;
    cameraAngle?: string;
    actionBeat?: string;
    shotPose?: string;
    shotExpression?: string;
    sourceImageUrl?: string | null;
    sourceImageLabel?: string;
    svgMarkup?: string | null;
    svgLayers?: SvgLayerInput | null;
    specCharacters?: Array<Record<string, unknown> | string>;
    animate?: boolean;
    width?: string;
    height?: string;
  } = $props();

  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let lastCategory = $state<string>('sculptural_object');
  let imageRevision = $state(0);
  let hovering = $state(false);
  let reducedMotion = $state(false);
  let rafId = 0;
  let startMs = 0;

  const imageCache = new Map<string, HTMLImageElement>();
  const failedUrls = new Set<string>();

  function resolveLoadedImage(url: string | null): HTMLImageElement | null {
    if (!url || failedUrls.has(url)) return null;
    const cached = imageCache.get(url);
    if (cached) {
      return cached.complete && cached.naturalWidth > 0 ? cached : null;
    }
    if (typeof Image === 'undefined') return null;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imageRevision += 1;
    };
    img.onerror = () => {
      failedUrls.add(url);
      imageCache.delete(url);
    };
    img.src = url;
    imageCache.set(url, img);
    return null;
  }

  function draw(timeSec = 0.45): void {
    const canvas = canvasEl;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(160, Math.round(rect.width || 640));
    const cssH = Math.max(90, Math.round(rect.height || 360));
    if (canvas.width !== cssW || canvas.height !== cssH) {
      canvas.width = cssW;
      canvas.height = cssH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const basePlan = analyzePromptVisuals(prompt || 'Studio product composition', presetId, specCharacters);
    const skipPrimitiveSvg = !sourceImageUrl && isLowDetailPrimitiveSvg(svgMarkup, basePlan.category, svgLayers);
    const svgLayerImages: Partial<Record<ParallaxLayerRole, CanvasImageSource | null>> = {};
    const layerDims: Partial<Record<ParallaxLayerRole, { w: number; h: number }>> = {};
    let loadedLayers = 0;

    if (!sourceImageUrl && !skipPrimitiveSvg && ((svgMarkup && svgMarkup.trim().startsWith('<svg')) || svgLayers)) {
      const parsed = extractSvgDepthLayers(svgMarkup, svgLayers);
      for (const role of ['bg', 'mid', 'hero', 'fg'] as ParallaxLayerRole[]) {
        const chunk = parsed[role];
        if (!chunk || !chunk.trim().startsWith('<svg')) continue;
        const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(chunk)}`;
        const img = resolveLoadedImage(url);
        if (img) {
          svgLayerImages[role] = img;
          layerDims[role] = { w: img.naturalWidth || 640, h: img.naturalHeight || 360 };
          loadedLayers += 1;
        }
      }
    }

    const svgDataUrl = !sourceImageUrl && !skipPrimitiveSvg && svgMarkup && svgMarkup.trim().startsWith('<svg')
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`
      : null;
    const loadedImg = resolveLoadedImage(sourceImageUrl || svgDataUrl);

    const plan: PromptVisualPlan = renderPromptArtToCanvas(ctx, cssW, cssH, {
      prompt: prompt || 'Studio product composition',
      preset: presetId,
      modelId,
      shotIndex,
      shotName,
      sceneType: sceneType || undefined,
      biome: biome || undefined,
      lightingPreset: lightingPreset ? mapLightHintToPresetId(lightingPreset) : undefined,
      cameraAngle: cameraAngle || undefined,
      actionBeat: actionBeat || undefined,
      shotPose: shotPose || undefined,
      shotExpression: shotExpression || undefined,
      timeSec,
      compact: true,
      isUploadedPhoto: Boolean(sourceImageUrl),
      sourceImage: loadedImg,
      sourceImageWidth: loadedImg?.naturalWidth || 0,
      sourceImageHeight: loadedImg?.naturalHeight || 0,
      sourceImageLabel,
      svgLayerImages: loadedLayers >= 2 ? svgLayerImages : null,
      layerDims: loadedLayers >= 2 ? layerDims : null,
      specCharacters
    });
    lastCategory = sourceImageUrl && loadedImg
      ? 'uploaded_source'
      : (loadedLayers >= 2 ? 'llm_svg_layered' : (loadedImg ? 'llm_svg' : plan.category));
  }

  $effect(() => {
    const _rev = imageRevision;
    const _p = prompt;
    const _pr = presetId;
    const _m = modelId;
    const _idx = shotIndex;
    const _sn = shotName;
    const _st = sceneType;
    const _bm = biome;
    const _lp = lightingPreset;
    const _ca = cameraAngle;
    const _ab = actionBeat;
    const _url = sourceImageUrl;
    const _svg = svgMarkup;
    const _layers = svgLayers;
    if (!(animate || hovering) || reducedMotion) {
      draw(0.45);
    }
  });

  $effect(() => {
    if (typeof window === 'undefined') return;
    if (!(animate || hovering) || reducedMotion) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      return;
    }
    startMs = performance.now();
    const tick = (now: number) => {
      draw(0.45 + (now - startMs) / 1000);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };
  });

  onMount(() => {
    const stopReduced = observeReducedMotion((v) => {
      reducedMotion = v;
    });
    draw(0.45);
    return () => {
      stopReduced();
    };
  });

  onDestroy(() => {
    if (rafId) cancelAnimationFrame(rafId);
    imageCache.clear();
    failedUrls.clear();
  });
</script>

<div
  role="img"
  aria-label={sourceImageLabel || shotName || prompt || 'Yamanaka 2D artwork'}
  class="relative overflow-hidden bg-slate-950 select-none"
  style="width: {width}; height: {height};"
  data-testid="yamanaka-pure-2d-stage"
  data-render-engine="pure-2d-canvas"
  data-art-category={lastCategory}
  onmouseenter={() => { hovering = true; }}
  onmouseleave={() => { hovering = false; }}
>
  <canvas
    bind:this={canvasEl}
    class="block w-full h-full"
    aria-hidden="true"
  ></canvas>
</div>
