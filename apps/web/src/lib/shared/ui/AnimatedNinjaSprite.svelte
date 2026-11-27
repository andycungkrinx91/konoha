<script lang="ts">
  /**
   * AnimatedNinjaSprite.svelte — Reusable living 2D ninja sprite renderer using existing /ninjas/*.webp assets.
   * Applies foot-anchored IDLE breathing (scaleY 1.0 -> 1.03, 3s loop), periodic 5s eye blink,
   * and WORKING faster breathing, small bounce, and faint circling foot dust particles.
   */
  let {
    src,
    alt,
    working = false,
    phaseIndex = 0,
    imgClass = 'h-16 w-auto object-contain select-none',
    wrapperClass = '',
    loading = 'lazy' as 'lazy' | 'eager',
    showFootDust = true
  }: {
    src: string;
    alt: string;
    working?: boolean;
    phaseIndex?: number;
    imgClass?: string;
    wrapperClass?: string;
    loading?: 'lazy' | 'eager';
    showFootDust?: boolean;
  } = $props();

  const breathDelaySec = $derived(-((Math.abs(phaseIndex) * 0.43) % 3));
  const blinkDelaySec = $derived(-((Math.abs(phaseIndex) * 0.87) % 5));
</script>

<span
  class="ninja-alive-wrapper relative inline-flex items-end justify-center {working ? 'ninja-breathe-working' : 'ninja-breathe-idle'} {wrapperClass}"
  style="animation-delay: {breathDelaySec}s;"
  data-ninja-alive="true"
  data-ninja-state={working ? 'working' : 'idle'}
>
  {#if working && showFootDust}
    <span class="ninja-foot-dust-ring pointer-events-none" aria-hidden="true">
      <span class="ninja-foot-dust-mote ninja-foot-dust-mote-a"></span>
      <span class="ninja-foot-dust-mote ninja-foot-dust-mote-b"></span>
      <span class="ninja-foot-dust-mote ninja-foot-dust-mote-c"></span>
      <span class="ninja-foot-dust-mote ninja-foot-dust-mote-d"></span>
    </span>
  {/if}

  <img
    {src}
    {alt}
    class="relative z-10 {imgClass}"
    {loading}
  />

  <span
    class="ninja-eye-blink-band pointer-events-none"
    style="animation-delay: {blinkDelaySec}s;"
    aria-hidden="true"
  ></span>
</span>
