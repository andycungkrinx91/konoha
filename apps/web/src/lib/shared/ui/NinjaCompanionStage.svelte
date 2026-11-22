<script>
  /**
   * NinjaCompanionStage.svelte — Animated route-matched ninja companion for console headers & pages.
   * Cycles between front stance and action lunge on hover/tap with anime chakra aura motion.
   */
  import { page } from '$app/state';
  import { getNinjasForRoute } from './ninjaRoster.js';
  import { animeEntrance } from '#lib/shared/motion/index.js';

  let { compact = false, showDuo = false } = $props();

  let activeIdx = $state(0);
  let isActionStance = $state(false);

  const routeNinjas = $derived(getNinjasForRoute(page.url.pathname));
  const leadNinja = $derived(routeNinjas[activeIdx % routeNinjas.length] || routeNinjas[0]);

  $effect(() => {
    if (page.url.pathname) {
      activeIdx = 0;
      isActionStance = false;
    }
  });

  function toggleCompanion() {
    if (routeNinjas.length > 1) {
      activeIdx = (activeIdx + 1) % routeNinjas.length;
    }
    isActionStance = !isActionStance;
  }
</script>

<div
  data-testid="ninja-companion-stage"
  data-ninja-slug={leadNinja.slug}
  class="relative flex items-center gap-2 shrink-0 select-none"
>
  <button
    type="button"
    onclick={toggleCompanion}
    onpointerenter={() => { isActionStance = true; }}
    onpointerleave={() => { isActionStance = false; }}
    aria-label="Inspect {leadNinja.name} ({leadNinja.role})"
    title="{leadNinja.name} — {leadNinja.tagline} (click to switch stance/partner)"
    class="group relative flex items-center gap-2.5 rounded-[5px] border px-2.5 py-1.5 transition-all duration-300 cursor-pointer overflow-visible"
    style="
      background: linear-gradient(135deg, color-mix(in srgb, var(--theme-grad-1) 14%, var(--theme-surface)) 0%, color-mix(in srgb, var(--theme-grad-4) 12%, var(--theme-surface)) 100%);
      border-color: color-mix(in srgb, var(--theme-grad-2) 40%, var(--color-border));
      box-shadow: 0 8px 20px -6px color-mix(in srgb, var(--theme-grad-1) 25%, transparent);
    "
  >
    <div
      class="pointer-events-none absolute -inset-1 rounded-[5px] opacity-25 group-hover:opacity-50 blur-md transition-opacity duration-300"
      style="background: var(--theme-4gradient);"
      aria-hidden="true"
    ></div>

    {#key `${leadNinja.id}-${page.url.pathname}`}
      <div
        use:animeEntrance={{ direction: 'right', distance: 20, duration: 420 }}
        class="relative z-10 flex items-end {compact ? 'h-12 w-11' : 'h-16 w-14'} justify-center"
      >
        <img
          src={isActionStance ? leadNinja.actionSrc : leadNinja.frontSrc}
          alt="{leadNinja.name} — {leadNinja.role}"
          class="{compact ? 'h-12' : 'h-16'} w-auto object-contain ninja-float-kinetic transition-transform duration-300 group-hover:scale-110 group-hover:-translate-y-1 drop-shadow-[0_6px_12px_rgba(0,0,0,0.42)]"
          loading="lazy"
        />
      </div>
    {/key}

    {#if !compact}
      <div class="relative z-10 text-left hidden sm:block pr-1 max-w-[130px]">
        <div class="text-[10px] font-mono font-bold uppercase tracking-wider truncate" style="color: var(--theme-focus);">
          {leadNinja.name}
        </div>
        <div class="text-[10px] font-semibold truncate" style="color: var(--color-text-muted);">
          {leadNinja.role}
        </div>
      </div>
    {/if}

    {#if showDuo && routeNinjas.length > 1}
      {@const partner = routeNinjas[(activeIdx + 1) % routeNinjas.length]}
      <img
        src={partner.frontSrc}
        alt="{partner.name} companion"
        class="relative z-10 hidden md:block h-12 w-auto object-contain opacity-85 group-hover:opacity-100 ninja-float-delayed transition-transform duration-300 group-hover:scale-105"
        loading="lazy"
      />
    {/if}
  </button>
</div>
