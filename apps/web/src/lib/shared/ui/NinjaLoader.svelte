<script>
  /**
   * NinjaLoader.svelte — Randomized Shinobi character loading state with anime-film chakra choreography.
   * Displays a randomly selected ninja model on every mount / loading transition.
   */
  import { onMount } from 'svelte';
  import { fade, scale } from 'svelte/transition';
  import { pickRandomNinja } from './ninjaRoster.js';
  import { motionDuration, animeEntrance } from '#lib/shared/motion/index.js';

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
      ? 'glass-card-3d rounded-[5px] border p-5 flex items-center justify-center gap-4'
      : 'glass-card-3d rounded-[5px] border p-8 sm:p-10 flex flex-col items-center justify-center text-center'} relative overflow-hidden"
  style="
    background: {fullscreen
      ? 'radial-gradient(circle at 50% 42%, color-mix(in srgb, var(--theme-grad-1) 18%, var(--theme-bg)) 0%, var(--theme-bg) 70%)'
      : 'linear-gradient(135deg, var(--theme-surface) 0%, color-mix(in srgb, var(--theme-surface) 84%, transparent) 100%)'};
    border-color: color-mix(in srgb, var(--theme-grad-2) 34%, var(--color-border));
    color: var(--theme-text);
  "
>
  <div
    class="pointer-events-none absolute top-0 left-0 right-0 h-1 animate-gradient-flow"
    style="background: var(--theme-4gradient-bar);"
    aria-hidden="true"
  ></div>

  <div
    class="pointer-events-none absolute inset-0 opacity-20 ninja-speedlines-bg"
    aria-hidden="true"
  ></div>

  <div
    in:scale={{ start: 0.92, duration: motionDuration(320) }}
    class="relative z-10 flex {compact ? 'flex-row items-center gap-4' : 'flex-col items-center gap-4'}"
  >
    <div
      use:animeEntrance={{ direction: 'up', distance: 22, duration: 420 }}
      class="relative {compact ? 'w-16 h-16' : 'w-32 h-32 sm:w-36 sm:h-36'} flex items-center justify-center shrink-0"
    >
      <!-- Outer 4-gradient rotating chakra seal ring -->
      <div
        class="absolute inset-0 rounded-full p-[2px] ninja-chakra-orbit"
        style="background: var(--theme-4gradient);"
        aria-hidden="true"
      >
        <div
          class="w-full h-full rounded-full"
          style="background: color-mix(in srgb, var(--theme-surface) 88%, transparent);"
        ></div>
      </div>

      <!-- Inner glowing pulse ring -->
      <div
        class="absolute inset-2 rounded-full opacity-35 blur-md ninja-aura-pulse"
        style="background: var(--theme-4gradient);"
        aria-hidden="true"
      ></div>

      <!-- Animated random ninja sprite -->
      <img
        src={actionPose ? activeNinja.actionSrc : activeNinja.frontSrc}
        alt="{activeNinja.name} loading animation"
        class="relative z-10 {compact ? 'h-14' : 'h-28 sm:h-32'} w-auto object-contain select-none ninja-float-kinetic drop-shadow-[0_10px_18px_rgba(0,0,0,0.45)]"
        loading="eager"
      />
    </div>

    <div class="{compact ? 'text-left' : 'text-center'} space-y-1.5 max-w-sm">
      <div class="inline-flex items-center gap-2 px-2.5 py-0.5 rounded-[5px] text-[10px] font-mono font-bold uppercase tracking-widest border" style="background: var(--theme-4gradient-subtle); border-color: color-mix(in srgb, var(--theme-grad-1) 42%, var(--color-border)); color: var(--theme-focus);">
        <span class="w-1.5 h-1.5 rounded-full animate-ping" style="background: var(--theme-grad-2);"></span>
        <span>{activeNinja.name} · {activeNinja.role}</span>
      </div>
      <p class="text-xs sm:text-sm font-semibold tracking-tight" style="color: var(--color-text);">
        {message}
      </p>
      <div class="w-44 {compact ? '' : 'mx-auto'} h-1.5 rounded-full overflow-hidden border" style="background: color-mix(in srgb, var(--color-border) 35%, transparent); border-color: var(--color-border);">
        <div
          class="h-full w-2/3 rounded-full ninja-loader-sweep"
          style="background: var(--theme-4gradient-bar);"
        ></div>
      </div>
    </div>
  </div>
</div>
