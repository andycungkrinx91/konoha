<script lang="ts">
  /**
   * Pure 2D Canvas stage for Yamanaka 2D Studio.
   * Zero Three.js or WebGL dependencies: renders prompt-driven 2D art and uploaded
   * product photos directly onto an HTML5 2D canvas.
   */
  import { onDestroy, onMount } from 'svelte';
  import {
    renderPromptArtToCanvas,
    type PromptVisualPlan
  } from '#lib/features/studio3d/promptArtRenderer.ts';

  let {
    prompt = 'Studio product composition',
    presetId = 'product_shot' as string | null,
    modelId = 'konoha-2d-studio-v1' as string | null,
    shotIndex = 0,
    shotName = '',
    sourceImageUrl = null as string | null,
    sourceImageLabel = '',
    svgMarkup = null as string | null,
    width = '100%',
    height = '100%'
  }: {
    prompt?: string;
    presetId?: string | null;
    modelId?: string | null;
    shotIndex?: number;
    shotName?: string;
    sourceImageUrl?: string | null;
    sourceImageLabel?: string;
    svgMarkup?: string | null;
    width?: string;
    height?: string;
  } = $props();

  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let lastCategory = $state<string>('sculptural_object');
  let imageRevision = $state(0);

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

  function draw(): void {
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

    const svgDataUrl = !sourceImageUrl && svgMarkup && svgMarkup.trim().startsWith('<svg')
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`
      : null;
    const loadedImg = resolveLoadedImage(sourceImageUrl || svgDataUrl);
    if (svgDataUrl && loadedImg) {
      ctx.clearRect(0, 0, cssW, cssH);
      ctx.drawImage(loadedImg, 0, 0, cssW, cssH);
      lastCategory = 'llm_svg';
      return;
    }
    const plan: PromptVisualPlan = renderPromptArtToCanvas(ctx, cssW, cssH, {
      prompt: prompt || 'Studio product composition',
      preset: presetId,
      modelId,
      shotIndex,
      shotName,
      timeSec: 0,
      compact: true,
      sourceImage: loadedImg,
      sourceImageWidth: loadedImg?.naturalWidth || 0,
      sourceImageHeight: loadedImg?.naturalHeight || 0,
      sourceImageLabel
    });
    lastCategory = loadedImg ? 'uploaded_source' : plan.category;
  }

  $effect(() => {
    const _rev = imageRevision;
    const _p = prompt;
    const _pr = presetId;
    const _m = modelId;
    const _idx = shotIndex;
    const _sn = shotName;
    const _url = sourceImageUrl;
    const _svg = svgMarkup;
    draw();
  });

  onMount(() => {
    draw();
  });

  onDestroy(() => {
    imageCache.clear();
    failedUrls.clear();
  });
</script>

<div
  class="relative overflow-hidden bg-slate-950 select-none"
  style="width: {width}; height: {height};"
  data-testid="yamanaka-pure-2d-stage"
  data-render-engine="pure-2d-canvas"
  data-art-category={lastCategory}
>
  <canvas
    bind:this={canvasEl}
    class="block w-full h-full"
    aria-label={sourceImageLabel || shotName || prompt || 'Yamanaka 2D artwork'}
  ></canvas>
</div>
