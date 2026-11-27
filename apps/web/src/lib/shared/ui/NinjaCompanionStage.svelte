<script lang="ts">
  /**
   * NinjaCompanionStage.svelte — Atmosphere tactile clay companion keycap for route heroes & header.
   * Switches stance and cycles route shinobi partners on hover/tap with anime choreography.
   */
  import { page } from '$app/state';
  import { getNinjasForRoute } from './ninjaRoster.ts';
  import { animeEntrance } from '#lib/shared/motion/index.ts';
  import AnimatedNinjaSprite from './AnimatedNinjaSprite.svelte';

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
    class="btn-3d group relative flex items-center gap-2.5 rounded-[16px] px-3 py-1.5 cursor-pointer overflow-visible"
  >
    {#key `${leadNinja.id}-${page.url.pathname}`}
      <div
        use:animeEntrance={{ direction: 'right', distance: 18, duration: 380 }}
        class="relative z-10 flex items-end {compact ? 'h-10 w-10' : 'h-16 w-14'} justify-center"
      >
        <AnimatedNinjaSprite
          src={isActionStance ? leadNinja.actionSrc : leadNinja.frontSrc}
          alt="{leadNinja.name} — {leadNinja.role}"
          working={isActionStance}
          phaseIndex={activeIdx}
          showFootDust={!compact}
          imgClass="{compact ? 'h-10' : 'h-16'} w-auto object-contain transition-transform duration-300 group-hover:scale-110 group-hover:-translate-y-0.5 drop-shadow-[0_6px_10px_rgba(0,0,0,0.35)]"
          loading="lazy"
        />
      </div>
    {/key}

    {#if !compact}
      <div class="relative z-10 text-left hidden sm:block pr-1 max-w-[132px]">
        <div class="text-[10.5px] font-mono font-bold uppercase tracking-wider truncate" style="color: var(--theme-focus);">
          {leadNinja.name}
        </div>
        <div class="text-[11px] font-semibold truncate" style="color: var(--am-ink-2);">
          {leadNinja.role}
        </div>
      </div>
    {/if}

    {#if showDuo && routeNinjas.length > 1}
      {@const partner = routeNinjas[(activeIdx + 1) % routeNinjas.length]}
      <AnimatedNinjaSprite
        src={partner.frontSrc}
        alt="{partner.name} companion"
        phaseIndex={activeIdx + 2}
        showFootDust={false}
        wrapperClass="relative z-10 hidden md:inline-flex"
        imgClass="h-12 w-auto object-contain opacity-85 group-hover:opacity-100 transition-transform duration-300 group-hover:scale-105"
        loading="lazy"
      />
    {/if}
  </button>
</div>
