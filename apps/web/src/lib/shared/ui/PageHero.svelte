<script>
  /**
   * PageHero.svelte — Anime-choreographed 4-color gradient console hero with live route ninja companion.
   * Preserves `.glass-card-3d` 5px radius and high-contrast Light/Dark legibility across all routes.
   */
  import NinjaCompanionStage from './NinjaCompanionStage.svelte';
  import { motionReveal } from '#lib/shared/motion/index.js';

  let {
    title = '',
    badgeText = '',
    badgeIcon = null,
    badge = null,
    description = '',
    desc = null,
    actions = null,
    stats = null,
    children = null,
    showNinja = true
  } = $props();
</script>

<div
  use:motionReveal={{ y: 14, duration: 380, immediate: true }}
  class="glass-card-3d relative overflow-hidden rounded-[5px] p-6 sm:p-8 border transition-all duration-300"
  style="
    background:
      linear-gradient(
        135deg,
        color-mix(in srgb, var(--theme-grad-1) 12%, var(--theme-surface)) 0%,
        color-mix(in srgb, var(--theme-grad-2) 7%, var(--theme-surface)) 34%,
        color-mix(in srgb, var(--theme-grad-3) 7%, var(--theme-surface)) 68%,
        color-mix(in srgb, var(--theme-grad-4) 12%, var(--theme-surface)) 100%
      );
    border-color: color-mix(in srgb, var(--theme-grad-2) 38%, var(--color-border));
    box-shadow: var(--shadow-3d);
  "
>
  <div
    class="pointer-events-none absolute top-0 left-0 right-0 h-1 animate-gradient-flow"
    style="background: var(--theme-4gradient-bar);"
    aria-hidden="true"
  ></div>
  <div
    class="pointer-events-none absolute -top-24 -right-24 w-72 h-72 rounded-full blur-3xl opacity-25 ninja-aura-pulse"
    style="background: var(--theme-4gradient);"
    aria-hidden="true"
  ></div>
  <div
    class="pointer-events-none absolute bottom-0 left-0 right-0 h-[2px] opacity-75"
    style="background: var(--theme-4gradient-bar);"
    aria-hidden="true"
  ></div>

  <div class="relative z-10 flex flex-col gap-5">
    <div class="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
      <div class="space-y-2 flex-1 min-w-0">
        {#if badge}
          {@render badge()}
        {:else if badgeText}
          <div
            class="inline-flex items-center gap-2 px-3 py-1 rounded-[5px] text-xs font-bold border"
            style="background: var(--theme-4gradient-subtle); color: var(--theme-focus); border-color: color-mix(in srgb, var(--theme-grad-1) 48%, var(--color-border));"
          >
            {#if badgeIcon}
              {@render badgeIcon()}
            {:else}
              <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
            {/if}
            <span>{badgeText}</span>
          </div>
        {/if}

        <h2 class="text-2xl lg:text-3xl font-black tracking-tight" style="color: var(--color-text);">
          {title}
        </h2>

        {#if desc}
          <div class="text-sm font-semibold max-w-2xl leading-relaxed" style="color: var(--color-text-muted);">
            {@render desc()}
          </div>
        {:else if description}
          <p class="text-sm font-semibold max-w-2xl leading-relaxed" style="color: var(--color-text-muted);">
            {description}
          </p>
        {/if}

        {#if children}
          {@render children()}
        {/if}
      </div>

      {#if showNinja}
        <div class="shrink-0 self-start">
          <NinjaCompanionStage />
        </div>
      {/if}
    </div>

    {#if stats || actions}
      <div class="flex flex-wrap items-center gap-2.5 pt-1 border-t" style="border-color: color-mix(in srgb, var(--theme-grad-2) 22%, var(--color-border));">
        {#if stats}
          {@render stats()}
        {/if}
        {#if actions}
          {@render actions()}
        {/if}
      </div>
    {/if}
  </div>
</div>
