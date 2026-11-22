<script module lang="ts">
  export const backgroundScene = {
    instance: null as any,
    playImpact() {
      if (this.instance && typeof this.instance.playImpact === 'function') {
        this.instance.playImpact();
      }
    },
    triggerThemeSupernova(palette: string[], mode: string) {
      if (this.instance && typeof this.instance.triggerThemeSupernova === 'function') {
        this.instance.triggerThemeSupernova(palette, mode);
      }
    }
  };
  if (typeof window !== 'undefined') {
    window.backgroundScene = backgroundScene;
  }
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { themeState } from '#lib/state/themeState.svelte.ts';
  import { authState } from '#lib/state/authState.svelte.ts';
  import { createEmberFieldEngine, type EmberEngineHandle } from './EmberFieldCanvas.ts';

  let canvasEl: HTMLCanvasElement | null = $state(null);
  let emberCanvasEl: HTMLCanvasElement | null = $state(null);
  let scene: any = null;
  let emberEngine: EmberEngineHandle | null = null;
  let reducedMotion = $state(false);

  const activePalette = $derived(themeState.currentRasengan);
  const isDark = $derived(themeState.currentMode === 'dark');
  const isAuthenticated = $derived(authState.isAuthenticated);

  // Keep the 3D Rasengan & cinematic ember field in sync with live theme/mode switches
  $effect(() => {
    const palette = activePalette;
    const mode = themeState.currentMode;
    const darkFlag = isDark;
    if (scene) {
      scene.updatePalette(palette, mode);
    }
    if (emberEngine) {
      emberEngine.setMode(darkFlag);
      emberEngine.setIntensity(isAuthenticated ? (darkFlag ? 0.84 : 0.7) : (darkFlag ? 1.0 : 0.82));
    }
  });

  // Switch between 8s login Supernova cycle and peaceful post-login cosmic orbit
  $effect(() => {
    const isAuth = isAuthenticated;
    if (scene && typeof scene.setPostLoginMode === 'function') {
      scene.setPostLoginMode(isAuth);
    }
  });

  onMount(() => {
    const mq = typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    reducedMotion = Boolean(mq?.matches);

    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    const onResizeEmbers = () => emberEngine?.resize();

    if (emberCanvasEl) {
      emberEngine = createEmberFieldEngine(emberCanvasEl, {
        isDark,
        reducedMotion,
        intensity: isAuthenticated ? (isDark ? 0.84 : 0.7) : (isDark ? 1.0 : 0.82)
      });
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', onResizeEmbers);
      }
    }

    if (canvasEl) {
      import('#lib/RasenganScene.ts')
        .then(({ RasenganScene }) => {
          if (disposed || !canvasEl) return;
          scene = new RasenganScene(canvasEl, {
            colors: activePalette,
            mode: themeState.currentMode,
            transparent: true,
            bloom: isDark,
            pixelRatioCap: 1.5,
            phaseDuration: 8.0,
            isPostLogin: Boolean(authState.isAuthenticated)
          });
          backgroundScene.instance = scene;

          if (typeof ResizeObserver !== 'undefined') {
            resizeObserver = new ResizeObserver(() => {
              if (scene && !disposed) scene.resize();
            });
            resizeObserver.observe(canvasEl);
          }
        })
        .catch(() => {
          if (canvasEl) canvasEl.hidden = true;
        });
    }

    const onMotionChange = (ev: MediaQueryListEvent) => {
      reducedMotion = ev.matches;
      if (scene) scene.reducedMotion = reducedMotion;
      if (emberEngine) emberEngine.setReducedMotion(reducedMotion);
    };
    mq?.addEventListener?.('change', onMotionChange);

    return () => {
      disposed = true;
      mq?.removeEventListener?.('change', onMotionChange);
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onResizeEmbers);
      }
      if (resizeObserver) resizeObserver.disconnect();
      if (emberEngine) {
        emberEngine.dispose();
        emberEngine = null;
      }
      if (scene) {
        scene.dispose();
        scene = null;
      }
      backgroundScene.instance = null;
    };
  });
</script>

<div
  id="shared-rasengan-bg-root"
  class="fixed inset-0 w-screen h-screen pointer-events-none z-0 overflow-hidden select-none"
  style="background-color: {!isAuthenticated && !isDark ? 'var(--bg-login, #ffffff)' : 'var(--am-canvas, var(--theme-bg))'};"
  aria-hidden="true"
>
  <!-- Atmospheric directional ambient glow + ground ember horizon mist -->
  <div
    class="absolute inset-0 z-0 pointer-events-none"
    style="background: {isDark
      ? 'radial-gradient(ellipse 75% 42% at 68% 96%, rgba(255, 92, 22, 0.24) 0%, rgba(220, 38, 38, 0.08) 46%, transparent 74%), radial-gradient(ellipse at 18% 12%, color-mix(in srgb, var(--theme-grad-1, #4f83ff) 12%, transparent) 0%, transparent 52%), radial-gradient(ellipse at 86% 18%, color-mix(in srgb, var(--theme-grad-4, #b18cff) 9%, transparent) 0%, transparent 50%)'
      : !isAuthenticated
        ? 'radial-gradient(ellipse 72% 36% at 66% 98%, rgba(255, 118, 32, 0.14) 0%, transparent 68%)'
        : 'radial-gradient(ellipse 70% 34% at 68% 98%, rgba(234, 88, 12, 0.12) 0%, transparent 66%), radial-gradient(ellipse at 14% 10%, color-mix(in srgb, var(--theme-grad-1, #0284c7) 6%, transparent) 0%, transparent 48%)'};"
    aria-hidden="true"
  ></div>

  <!-- Animated basal ground magma / fire horizon band -->
  <div
    class="absolute inset-x-0 bottom-0 h-[30vh] z-0 pointer-events-none kyubi-ground-glow"
    style="
      background: {isDark
        ? 'radial-gradient(ellipse 88% 70% at 62% 105%, rgba(255, 115, 29, 0.34) 0%, rgba(220, 38, 38, 0.14) 48%, transparent 78%)'
        : 'radial-gradient(ellipse 84% 62% at 62% 105%, rgba(249, 115, 22, 0.16) 0%, rgba(234, 88, 12, 0.06) 50%, transparent 78%)'};
      opacity: {isAuthenticated ? 0.72 : 1};
    "
    aria-hidden="true"
  ></div>

  <!-- Single shared WebGL 3D Rasengan canvas across login and console -->
  <canvas
    bind:this={canvasEl}
    class="absolute inset-0 w-full h-full block pointer-events-none z-0 transition-opacity duration-500"
    style="opacity: {isAuthenticated ? (isDark ? 0.09 : 0.06) : (isDark ? 0.16 : 0.10)};"
    aria-hidden="true"
  ></canvas>

  <!-- Cinematic transparent 9-Tailed Fox Key Art shared across Login & Dashboard -->
  <div
    data-testid="kyubi-cinematic-backdrop"
    class="absolute inset-0 z-0 pointer-events-none flex items-end {isAuthenticated ? 'justify-end' : 'justify-end lg:pr-[2vw]'}"
    aria-hidden="true"
  >
    <img
      src="/fox_kyubi_bg.webp"
      alt=""
      decoding="async"
      fetchpriority="high"
      draggable="false"
      class="kyubi-fox-cinematic select-none pointer-events-none object-contain transition-all duration-700"
      style="
        width: {isAuthenticated ? 'min(74vh, 720px)' : 'min(84vh, 840px)'};
        height: {isAuthenticated ? 'min(74vh, 720px)' : 'min(84vh, 840px)'};
        max-width: {isAuthenticated ? '68vw' : '88vw'};
        transform: translate3d({isAuthenticated ? '4%' : '2%'}, 3%, 0);
        opacity: {isAuthenticated ? (isDark ? 0.44 : 0.28) : (isDark ? 0.68 : 0.46)};
        filter: {isDark
          ? 'drop-shadow(0 0 42px rgba(255, 96, 20, 0.34)) saturate(1.12)'
          : 'drop-shadow(0 8px 26px rgba(234, 88, 12, 0.20)) saturate(1.06)'};
      "
    />
  </div>

  <!-- GPU-friendly Canvas2D Fire-Sparkling & Rising Embers over Ground Horizon -->
  <canvas
    bind:this={emberCanvasEl}
    data-testid="kyubi-fire-embers-canvas"
    class="absolute inset-0 w-full h-full block pointer-events-none z-0 transition-opacity duration-500"
    style="opacity: {isAuthenticated ? (isDark ? 0.85 : 0.68) : (isDark ? 0.96 : 0.82)};"
    aria-hidden="true"
  ></canvas>
</div>
