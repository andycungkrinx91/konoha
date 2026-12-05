<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { getNinjaBySlug } from '#lib/shared/ui/ninjaRoster.ts';
  import { observeReducedMotion } from '#lib/shared/motion/index.ts';
  import {
    DEFAULT_EPISODE_SPEC,
    evaluateEpisodeFrame,
    type EpisodeFrameState,
    type EpisodeSpec
  } from './threlteEpisodeDirector.ts';
  import {
    analyzePromptVisuals,
    renderPromptArtToCanvas,
    shouldUseNinjaSpriteStage
  } from './promptArtRenderer.ts';
  import {
    drawAnimeFilmOverlays,
    extractSvgDepthLayers,
    isLowDetailPrimitiveSvg,
    type ParallaxLayerRole,
    type SvgLayerInput
  } from './animeLayeredMotion.ts';

  let {
    spec = DEFAULT_EPISODE_SPEC as EpisodeSpec,
    playing = true,
    frameIndex = 0,
    shotIndex = undefined as number | undefined,
    shotName = '' as string,
    presetId = null as string | null,
    letterbox = true,
    showHud = false,
    width = '100%',
    height = '100%',
    compact = false,
    onFrameEvaluated = null as ((state: EpisodeFrameState) => void) | null
  }: {
    spec?: EpisodeSpec;
    playing?: boolean;
    frameIndex?: number;
    shotIndex?: number;
    shotName?: string;
    presetId?: string | null;
    letterbox?: boolean;
    showHud?: boolean;
    width?: string;
    height?: string;
    compact?: boolean;
    onFrameEvaluated?: ((state: EpisodeFrameState) => void) | null;
  } = $props();

  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let lastFrameState = $state<EpisodeFrameState | null>(null);
  let lastArtCategory = $state<string>('sculptural_object');
  let reducedMotion = $state(false);
  let imageRevision = $state(0);

  const effectivePrompt = $derived(
    String(((spec as unknown as Record<string, unknown>)?.prompt) || spec?.title || '').trim()
  );
  const effectivePreset = $derived(
    presetId || String(((spec as unknown as Record<string, unknown>)?.stylePreset) || ((spec as unknown as Record<string, unknown>)?.preset) || '').trim() || null
  );
  const effectiveModelId = $derived(
    String(((spec as unknown as Record<string, unknown>)?.modelId) || '').trim() || null
  );
  const explicitStage = $derived(
    String(
      (spec as unknown as Record<string, unknown>)?.stage
      ?? (spec?.threlteStage as Record<string, unknown> | undefined)?.engine
      ?? (spec?.threlteStage as Record<string, unknown> | undefined)?.stage
      ?? ''
    ).trim().toLowerCase()
  );
  const specSourceImages = $derived(
    Array.isArray((spec as unknown as Record<string, unknown>)?.sourceImages)
      ? ((spec as unknown as Record<string, unknown>).sourceImages as Array<{ url?: string; label?: string }>)
          .filter((item) => item && typeof item.url === 'string' && item.url.startsWith('/api/v1/yamanaka/source-images/'))
      : []
  );
  const specLlmSvgImages = $derived.by(() => {
    const rawScenes = ((spec as unknown as Record<string, any>)?.llmArtwork)?.scenes;
    if (!Array.isArray(rawScenes)) return [];
    const baseCategory = analyzePromptVisuals(effectivePrompt, effectivePreset).category;
    return (rawScenes as Array<{
      shotId?: string | number;
      svg?: string;
      name?: string;
      layers?: SvgLayerInput;
    }>)
      .filter((item) => item && ((typeof item.svg === 'string' && item.svg.trim().startsWith('<svg')) || Boolean(item.layers)))
      .filter((item) => !isLowDetailPrimitiveSvg(item.svg, baseCategory, item.layers))
      .map((item) => {
        const safeSvg = typeof item.svg === 'string' && item.svg.trim().startsWith('<svg') ? item.svg.trim() : null;
        const resolvedLayers = extractSvgDepthLayers(safeSvg, item.layers);
        const layerUrls: Partial<Record<ParallaxLayerRole, string>> = {};
        for (const role of ['bg', 'mid', 'hero', 'fg'] as ParallaxLayerRole[]) {
          const chunk = resolvedLayers[role];
          if (chunk && chunk.trim().startsWith('<svg')) {
            layerUrls[role] = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(chunk)}`;
          }
        }
        return {
          shotId: item.shotId !== undefined ? String(item.shotId) : '',
          url: safeSvg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(safeSvg)}` : null,
          label: String(item.name || ''),
          layerUrls
        };
      });
  });
  const useNinjaSprites = $derived(
    specSourceImages.length === 0
    && specLlmSvgImages.length === 0
    && shouldUseNinjaSpriteStage(effectivePrompt, effectivePreset, explicitStage || null, {
      sceneType: String(spec?.sceneType || ''),
      characters: spec?.characters
    })
  );

  const imageCache = new Map<string, HTMLImageElement>();
  const failedUrls = new Set<string>();
  let rafId = 0;
  let lastTickMs = 0;
  let elapsedSec = 0;

  function toHex(colorInt: number): string {
    return '#' + (colorInt & 0xffffff).toString(16).padStart(6, '0');
  }

  function resolveSourceImage(url: string): HTMLImageElement | null {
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

  export async function waitForSourceImagesReady(timeoutMs = 4000): Promise<void> {
    const urlsToWarm: string[] = [];
    for (const item of specSourceImages) {
      if (item.url) urlsToWarm.push(item.url);
    }
    for (const scene of specLlmSvgImages) {
      if (scene.url) urlsToWarm.push(scene.url);
      for (const layerUrl of Object.values(scene.layerUrls)) {
        if (layerUrl) urlsToWarm.push(layerUrl);
      }
    }
    if (urlsToWarm.length === 0 || typeof Image === 'undefined') return;
    for (const url of urlsToWarm) {
      resolveSourceImage(url);
    }
    const deadline = Date.now() + timeoutMs;
    await new Promise<void>((resolve) => {
      const check = () => {
        const allSettled = urlsToWarm.every((url) => {
          if (!url || failedUrls.has(url)) return true;
          const cached = imageCache.get(url);
          return Boolean(cached && cached.complete);
        });
        if (allSettled || Date.now() >= deadline) {
          resolve();
          return;
        }
        setTimeout(check, 25);
      };
      check();
    });
  }

  function resolveSprite(slug: string, poseKey: string, sceneType = 'dialogue'): HTMLImageElement | null {
    const ninja = getNinjaBySlug(slug);
    const allowCombat = /\b(combat|action|duel|clash|fight|battle)\b/i.test(sceneType);
    const safePose = !allowCombat && (poseKey === 'q34' || poseKey === 'action' || poseKey === 'dash' || poseKey === 'ult')
      ? 'front'
      : poseKey;
    const keyMap: Record<string, string> = {
      front: ninja.frontSrc,
      walk: ninja.walkSrc,
      jump: ninja.jumpSrc,
      fall: ninja.fallSrc,
      dash: ninja.dashSrc,
      work: ninja.workSrc,
      ult: ninja.ultSrc,
      crouch: ninja.crouchSrc,
      q34: ninja.actionSrc
    };
    const url = keyMap[safePose] || ninja.frontSrc;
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

  function renderFrameToCanvas(state: EpisodeFrameState): void {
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

    if (!useNinjaSprites) {
      const resolvedShotIndex = typeof shotIndex === 'number'
        ? shotIndex
        : (Number.isFinite(state.shotIndex) ? state.shotIndex : 0);
      const activeShotObj = Array.isArray(spec?.shots) ? spec.shots[resolvedShotIndex] : undefined;
      const resolvedShotName = shotName || state.shotName || String(activeShotObj?.name || '');
      const hasUploadedPhotos = specSourceImages.length > 0;
      const activePhoto = hasUploadedPhotos
        ? specSourceImages[resolvedShotIndex % specSourceImages.length]
        : null;
      const matchedLlmScene = !hasUploadedPhotos && specLlmSvgImages.length > 0
        ? (specLlmSvgImages.find((s) => s.shotId && s.shotId === String(state.shotId))
          || (resolvedShotIndex < specLlmSvgImages.length
            ? specLlmSvgImages[resolvedShotIndex]
            : (specLlmSvgImages.length === 1 ? specLlmSvgImages[0] : null)))
        : null;

      const svgLayerImages: Partial<Record<ParallaxLayerRole, CanvasImageSource | null>> = {};
      const layerDims: Partial<Record<ParallaxLayerRole, { w: number; h: number }>> = {};
      if (matchedLlmScene) {
        for (const role of ['bg', 'mid', 'hero', 'fg'] as ParallaxLayerRole[]) {
          const lUrl = matchedLlmScene.layerUrls[role];
          const lImg = lUrl ? resolveSourceImage(lUrl) : null;
          if (lImg) {
            svgLayerImages[role] = lImg;
            layerDims[role] = { w: lImg.naturalWidth || 640, h: lImg.naturalHeight || 360 };
          }
        }
      }

      const fallbackUrl = activePhoto?.url || matchedLlmScene?.url || null;
      const loadedSourceImg = fallbackUrl ? resolveSourceImage(fallbackUrl) : null;
      const rawChars = Array.isArray((spec as unknown as Record<string, unknown>)?.characters)
        ? ((spec as unknown as Record<string, unknown>).characters as Array<Record<string, unknown> | string>)
        : undefined;
      const artStyle = String(((spec as unknown as Record<string, unknown>)?.artStyle) || '');
      const plan = renderPromptArtToCanvas(ctx, cssW, cssH, {
        prompt: effectivePrompt || 'Studio composition',
        preset: effectivePreset,
        modelId: effectiveModelId,
        shotIndex: resolvedShotIndex,
        shotName: resolvedShotName,
        sceneType: state.sceneType,
        biome: state.biome,
        lightingPreset: state.lightingPreset,
        cameraAngle: state.cameraAngle || activeShotObj?.cameraAngle,
        actionBeat: state.actionBeat || activeShotObj?.actionBeat,
        shotPose: state.shotPose || activeShotObj?.pose,
        shotExpression: state.shotExpression || activeShotObj?.expression,
        timeSec: state.timeSec,
        compact,
        isUploadedPhoto: hasUploadedPhotos,
        sourceImage: loadedSourceImg,
        sourceImageWidth: loadedSourceImg?.naturalWidth || 0,
        sourceImageHeight: loadedSourceImg?.naturalHeight || 0,
        sourceImageLabel: activePhoto?.label || matchedLlmScene?.label || '',
        svgLayerImages,
        layerDims,
        frameState: state,
        specCharacters: rawChars,
        artStyle
      });
      const loadedLayerCount = Object.keys(svgLayerImages).length;
      lastArtCategory = hasUploadedPhotos && loadedSourceImg
        ? 'uploaded_source'
        : (loadedLayerCount >= 2 ? 'llm_svg_layered' : (loadedSourceImg ? 'llm_svg' : plan.category));
      return;
    }

    lastArtCategory = analyzePromptVisuals(effectivePrompt, effectivePreset).category;
    const bgHex = toHex(state.lightConfig.bg);
    const keyHex = toHex(state.lightConfig.key[0]);
    const rimHex = toHex(state.lightConfig.rim[0]);
    const parallaxX = (state.cameraPosition[0] || 0) * -14;
    const horizonY = cssH * 0.64;

    const skyGrad = ctx.createLinearGradient(0, 0, 0, cssH);
    skyGrad.addColorStop(0, bgHex);
    skyGrad.addColorStop(0.65, '#1e293b');
    skyGrad.addColorStop(1, '#0f172a');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, cssW, cssH);

    const glowGrad = ctx.createRadialGradient(
      cssW * 0.5 + parallaxX * 0.4,
      horizonY * 0.85,
      10,
      cssW * 0.5 + parallaxX * 0.4,
      horizonY * 0.85,
      cssW * 0.55
    );
    glowGrad.addColorStop(0, `${rimHex}44`);
    glowGrad.addColorStop(1, 'rgba(15, 23, 42, 0)');
    ctx.fillStyle = glowGrad;
    ctx.fillRect(0, 0, cssW, cssH);

    // Distant horizon silhouettes shifted by camera parallax
    ctx.fillStyle = 'rgba(15, 23, 42, 0.52)';
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    for (let step = 0; step <= 8; step += 1) {
      const px = (step / 8) * cssW;
      const ridge = Math.sin(step * 1.15 + (state.cameraPosition[0] || 0) * 0.35) * (cssH * 0.08);
      ctx.lineTo(px, horizonY - Math.abs(ridge) - cssH * 0.04);
    }
    ctx.lineTo(cssW, horizonY);
    ctx.closePath();
    ctx.fill();

    // Ground plane
    const groundGrad = ctx.createLinearGradient(0, horizonY, 0, cssH);
    groundGrad.addColorStop(0, '#1e293b');
    groundGrad.addColorStop(1, '#0b1120');
    ctx.fillStyle = groundGrad;
    ctx.fillRect(0, horizonY, cssW, cssH - horizonY);

    ctx.strokeStyle = `${keyHex}33`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    ctx.lineTo(cssW, horizonY);
    ctx.stroke();

    // Render actors sorted back-to-front by Z
    const sortedActors = [...state.actors].sort((a, b) => a.z - b.z);
    for (const actor of sortedActors) {
      const screenX = cssW * 0.5 + (actor.x - (state.cameraPosition[0] || 0) * 0.25) * (cssW * 0.14);
      const baseLineY = cssH * 0.78 - actor.y * (cssH * 0.16);
      const spriteH = cssH * (compact ? 0.52 : 0.46) * Math.max(0.5, actor.scaleY || 1);
      const spriteW = spriteH * 0.72 * Math.max(0.5, actor.scaleX || 1);

      ctx.save();
      ctx.translate(screenX, baseLineY);
      ctx.fillStyle = 'rgba(2, 6, 23, 0.45)';
      ctx.beginPath();
      ctx.ellipse(0, 4, spriteW * 0.36, 7, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.rotate(actor.rotZ || 0);
      ctx.scale(actor.facing < 0 ? -1 : 1, 1);

      const img = resolveSprite(actor.slug, actor.poseKey, state.sceneType);
      if (img) {
        const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
        const drawH = spriteH;
        const drawW = drawH * aspect;
        ctx.drawImage(img, -drawW * 0.5, -drawH, drawW, drawH);
      } else {
        ctx.fillStyle = keyHex;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.moveTo(-spriteW * 0.24, -spriteH * 0.04);
        ctx.quadraticCurveTo(-spriteW * 0.28, -spriteH * 0.48, -spriteW * 0.16, -spriteH * 0.72);
        ctx.lineTo(spriteW * 0.16, -spriteH * 0.72);
        ctx.quadraticCurveTo(spriteW * 0.28, -spriteH * 0.48, spriteW * 0.24, -spriteH * 0.04);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0, -spriteH * 0.82, spriteH * 0.11, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    drawAnimeFilmOverlays(ctx, state, cssW, cssH, compact);
  }

  export function renderDeterministicFrame(
    idx: number,
    totalFramesOverride?: number,
    fpsOverride?: number
  ): EpisodeFrameState {
    const fps = Number(fpsOverride) > 0
      ? Number(fpsOverride)
      : (Number(spec?.fps) > 0 ? Number(spec.fps) : 24);
    const durationSec = Number(spec?.durationSec) > 0 ? Number(spec.durationSec) : 6;
    const total = Number(totalFramesOverride) > 0
      ? Math.max(1, Math.round(Number(totalFramesOverride)))
      : Math.max(1, Math.round(fps * durationSec));
    const safeIdx = ((Math.round(idx) % total) + total) % total;
    const nextState = evaluateEpisodeFrame(spec, safeIdx, total, fps);
    lastFrameState = nextState;
    renderFrameToCanvas(nextState);
    if (onFrameEvaluated) onFrameEvaluated(nextState);
    return nextState;
  }

  function evaluateAndDraw(idx: number): EpisodeFrameState {
    return renderDeterministicFrame(idx);
  }

  $effect(() => {
    const _rev = imageRevision;
    const _spec = spec;
    const _idx = frameIndex;
    const _shotIdx = shotIndex;
    const _shotName = shotName;
    const _preset = presetId;
    if (!playing || reducedMotion || compact) {
      evaluateAndDraw(_idx);
    }
  });

  onMount(() => {
    const stopReduced = observeReducedMotion((v: boolean) => {
      reducedMotion = v;
    });

    const tickLoop = (nowMs: number) => {
      if (playing && !reducedMotion && !compact) {
        const dt = lastTickMs ? Math.min((nowMs - lastTickMs) / 1000, 0.08) : 0;
        lastTickMs = nowMs;
        const fps = Number(spec?.fps) > 0 ? Number(spec.fps) : 24;
        const durationSec = Number(spec?.durationSec) > 0 ? Number(spec.durationSec) : 6;
        elapsedSec = (elapsedSec + dt) % durationSec;
        const idx = Math.floor(elapsedSec * fps);
        evaluateAndDraw(idx);
      } else {
        lastTickMs = nowMs;
      }
      rafId = requestAnimationFrame(tickLoop);
    };

    evaluateAndDraw(frameIndex);
    rafId = requestAnimationFrame(tickLoop);

    return () => {
      stopReduced();
      if (rafId) cancelAnimationFrame(rafId);
    };
  });

  onDestroy(() => {
    if (rafId) cancelAnimationFrame(rafId);
    imageCache.clear();
    failedUrls.clear();
  });

  const showLetterbox = $derived(
    compact
      ? false
      : (typeof spec?.letterbox === 'boolean' ? (spec.letterbox && letterbox) : letterbox)
  );
  const activeSubtitle = $derived(
    lastFrameState?.activeSubtitle?.text ? lastFrameState.activeSubtitle : null
  );
</script>

<div
  class="relative overflow-hidden bg-slate-950 select-none"
  style="width: {width}; height: {height};"
  data-testid="anime-canvas-cpu-stage"
  data-render-engine="canvas-2d-cpu"
  data-art-engine={useNinjaSprites ? 'ninja-sprite-stage' : 'prompt-2d-art'}
  data-art-category={lastArtCategory}
  data-shot-id={lastFrameState?.shotId || ''}
  data-frame-index={String(lastFrameState?.frameIndex ?? 0)}
>
  <canvas
    bind:this={canvasEl}
    class="block w-full h-full"
    aria-label="CPU software 2D anime preview canvas"
  ></canvas>

  {#if showLetterbox && !compact}
    <div
      class="pointer-events-none absolute inset-x-0 top-0 z-10 bg-black"
      style="height: 11.5%;"
      aria-hidden="true"
    ></div>
    <div
      class="pointer-events-none absolute inset-x-0 bottom-0 z-10 bg-black"
      style="height: 11.5%;"
      aria-hidden="true"
    ></div>
  {/if}

  {#if lastFrameState?.impactFlash && !compact}
    <div
      class="pointer-events-none absolute inset-0 z-20 mix-blend-difference"
      style="background-color: #ffffff;"
      aria-hidden="true"
    ></div>
  {/if}

  {#if activeSubtitle && !compact}
    <div
      class="pointer-events-none absolute inset-x-0 z-20 flex justify-center px-4"
      style="bottom: {showLetterbox ? '13.5%' : '4%'};"
      data-testid="episode-subtitle-cpu"
    >
      <div class="max-w-[84%] rounded-[6px] bg-black/80 px-3.5 py-1.5 text-center border border-white/15">
        {#if activeSubtitle.speaker}
          <span
            class="block text-[10.5px] font-bold uppercase tracking-wider"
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

  {#if showHud && lastFrameState && !compact}
    <div
      class="pointer-events-none absolute bottom-3 left-3 z-30 px-2.5 py-1 rounded-[4px] bg-black/75 text-white text-[11px] font-mono"
      data-testid="episode-hud-cpu"
    >
      CPU 2D · {lastFrameState.shotId} · f{lastFrameState.frameIndex}/{lastFrameState.totalFrames} · {lastFrameState.timeSec.toFixed(2)}s
    </div>
  {/if}
</div>
