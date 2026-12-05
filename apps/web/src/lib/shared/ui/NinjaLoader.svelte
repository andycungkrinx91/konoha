<script lang="ts">
  /**
   * NinjaLoader.svelte — Randomized Shinobi loading state inside an Atmosphere sculptural clay stage.
   * Displays a randomly selected ninja model on every mount / loading transition with anime choreography.
   */
  import { onMount } from 'svelte';
  import { fade, scale } from 'svelte/transition';
  import { pickRandomNinja } from './ninjaRoster.ts';
  import { motionDuration, animeEntrance } from '#lib/shared/motion/index.ts';
  import AnimatedNinjaSprite from './AnimatedNinjaSprite.svelte';

  let {
    message = 'Synchronizing Konoha chakra streams…',
    fullscreen = false,
    compact = false,
    ninjaId = ''
  } = $props();

  let activeNinja = $state(pickRandomNinja());
  let actionPose = $state(false);

  $effect(() => {
    if (ninjaId) {
      activeNinja = pickRandomNinja();
    }
  });

  onMount(() => {
    activeNinja = pickRandomNinja();
    const timer = setInterval(() => {
      actionPose = !actionPose;
    }, 1150);
    return () => clearInterval(timer);
  });
</script>

<div
  transition:fade={{ duration: motionDuration(200) }}
  data-testid="konoha-ninja-loader"
  data-ninja-id={activeNinja.id}
  role="status"
  aria-live="polite"
  class="{fullscreen
    ? 'fixed inset-0 z-50 flex items-center justify-center p-6'
    : compact
      ? 'glass-card-3d p-5 flex items-center justify-center gap-4'
      : 'glass-card-3d p-8 sm:p-10 flex flex-col items-center justify-center text-center'} relative overflow-hidden"
  style="
    background: {fullscreen ? 'var(--am-canvas)' : ''};
    color: var(--am-ink);
  "
>
  <div
    class="pointer-events-none absolute inset-0 opacity-15 ninja-speedlines-bg"
    aria-hidden="true"
  ></div>

  <div
    in:scale={{ start: 0.94, duration: motionDuration(300) }}
    class="relative z-10 {fullscreen ? 'glass-card-3d p-8 sm:p-10 max-w-md w-full' : ''} flex {compact ? 'flex-row items-center gap-4' : 'flex-col items-center gap-4'}"
  >
    <div
      use:animeEntrance={{ direction: 'up', distance: 20, duration: 400 }}
      class="relative {compact ? 'w-16 h-16' : 'w-32 h-32 sm:w-36 sm:h-36'} flex items-center justify-center shrink-0"
    >
      <div
        class="absolute inset-0 rounded-full p-[3px] ninja-chakra-orbit"
        style="background: var(--theme-4gradient);"
        aria-hidden="true"
      >
        <div
          class="w-full h-full rounded-full"
          style="background: var(--am-well-bg); box-shadow: var(--am-well-sm);"
        ></div>
      </div>

      <div
        class="absolute inset-2 rounded-full opacity-30 blur-md ninja-aura-pulse"
        style="background: var(--theme-4gradient);"
        aria-hidden="true"
      ></div>

      <AnimatedNinjaSprite
        src={actionPose ? activeNinja.actionSrc : activeNinja.frontSrc}
        alt="{activeNinja.name} loading animation"
        working={true}
        phaseIndex={0}
        showFootDust={!compact}
        wrapperClass="relative z-10"
        imgClass="{compact ? 'h-14' : 'h-28 sm:h-32'} w-auto object-contain select-none drop-shadow-[0_10px_16px_rgba(0,0,0,0.4)]"
        loading="eager"
      />
    </div>

    <div class="{compact ? 'text-left' : 'text-center'} space-y-2 max-w-sm">
      <div class="am-well-pill inline-flex items-center gap-2 px-3 py-1 text-[10.5px] font-mono font-bold uppercase tracking-widest" style="color: var(--theme-focus);">
        <span>{activeNinja.name} · {activeNinja.role}</span>
      </div>
      <p class="font-display text-sm sm:text-base font-bold tracking-tight" style="color: var(--am-ink);">
        {message}
      </p>
      <div class="w-48 {compact ? '' : 'mx-auto'} h-2 rounded-full overflow-hidden progress-track-3d">
        <div
          class="h-full w-2/3 rounded-full ninja-loader-sweep"
          style="background: var(--theme-4gradient-bar);"
        ></div>
      </div>
    </div>
  </div>
</div>
