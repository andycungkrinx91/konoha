<script lang="ts">
  /**
   * PageHero.svelte — Atmosphere tactile soft-clay hero header with 4-color gradient accents
   * and an animated route-matched Shinobi companion across all console pages.
   */
  import NinjaCompanionStage from './NinjaCompanionStage.svelte';
  import { motionReveal } from '#lib/shared/motion/index.ts';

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
  class="glass-card-3d relative overflow-hidden p-6 sm:p-7 transition-all duration-300"
>
  <div
    class="pointer-events-none absolute -top-24 -right-24 w-72 h-72 rounded-full blur-3xl opacity-18 ninja-aura-pulse"
    style="background: var(--theme-4gradient);"
    aria-hidden="true"
  ></div>

  <div class="relative z-10 flex flex-col gap-5">
    <div class="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
      <div class="space-y-2 flex-1 min-w-0">
        {#if badge}
          {@render badge()}
        {:else if badgeText}
          <div
            class="am-well-pill inline-flex items-center gap-2 px-3 py-1 text-[11px] font-mono font-bold uppercase tracking-wider"
            style="color: var(--theme-focus);"
          >
            {#if badgeIcon}
              {@render badgeIcon()}
            {:else}
              <span class="w-1.5 h-1.5 rounded-full" style="background: var(--theme-4gradient);"></span>
            {/if}
            <span>{badgeText}</span>
          </div>
        {/if}

        <h2 class="font-display text-2xl lg:text-[32px] font-extrabold tracking-tight leading-tight" style="color: var(--am-ink);">
          {title}
        </h2>

        {#if desc}
          <div class="text-[13.5px] font-medium max-w-2xl leading-relaxed" style="color: var(--am-ink-2);">
            {@render desc()}
          </div>
        {:else if description}
          <p class="text-[13.5px] font-medium max-w-2xl leading-relaxed" style="color: var(--am-ink-2);">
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
      <div class="flex flex-wrap items-center gap-2.5 pt-3 border-t" style="border-color: var(--am-line);">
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
