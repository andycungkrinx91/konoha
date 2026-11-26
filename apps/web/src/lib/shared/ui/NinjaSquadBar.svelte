<script lang="ts">
  /**
   * NinjaSquadBar.svelte — Atmosphere tactile soft-clay 9-ninja 2D anime Threlte stage for the Dashboard.
   * Showcases all 9 shinobi models on sculptural clay keycap pedestals with a live Threlte 2D anime spotlight.
   */
  import { NINJA_ROSTER, type AnimeMotionMode } from './ninjaRoster.ts';
  import { motionReveal, magneticHover } from '#lib/shared/motion/index.ts';
  import ThrelteNinja2DStage from './ThrelteNinja2DStage.svelte';

  let activeId = $state('01_sannin');
  let hoveredId = $state('');
  let motionMode = $state<AnimeMotionMode>('idle');

  const selectedNinja = $derived(
    NINJA_ROSTER.find((n) => n.id === activeId) || NINJA_ROSTER[0]
  );
</script>

<section
  use:motionReveal={{ y: 18, duration: 460, staggerSelector: '.ninja-squad-card', staggerMs: 42 }}
  data-testid="dashboard-ninja-squad-stage"
  class="glass-card-3d p-6 h-full flex flex-col justify-between gap-4 relative overflow-hidden"
>
  <div class="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
    <div class="lg:col-span-8 space-y-2">
      <div class="am-well-pill inline-flex items-center gap-2 px-3 py-1 text-[10.5px] font-mono font-bold uppercase tracking-widest" style="color: var(--theme-focus);">
        <span class="w-2 h-2 rounded-full animate-pulse" style="background: var(--theme-4gradient);"></span>
        <span>Shinobi Live Ensemble · 9 Animated 2D Threlte Models</span>
      </div>
      <h3 class="font-display text-lg sm:text-xl font-extrabold tracking-tight" style="color: var(--am-ink);">
        {selectedNinja.name} — <span style="color: var(--theme-focus);">{selectedNinja.role}</span>
      </h3>
      <p class="text-[12.5px] font-medium max-w-xl" style="color: var(--am-ink-2);">
        {selectedNinja.tagline} · Station: <strong style="color: var(--am-ink);">{selectedNinja.stationName}</strong> · Weapon: <strong style="color: var(--am-ink);">{selectedNinja.weaponName}</strong>
      </p>
    </div>

    <div class="lg:col-span-4">
      <ThrelteNinja2DStage
        ninja={selectedNinja}
        mode={motionMode}
        height="196px"
        showControls={true}
        onModeChange={(next) => { motionMode = next; }}
      />
    </div>
  </div>

  <div class="relative z-10 am-well p-2.5 grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2">
    {#each NINJA_ROSTER as ninja, idx (ninja.id)}
      {@const isSelected = activeId === ninja.id}
      {@const isAction = hoveredId === ninja.id || isSelected}
      <button
        type="button"
        use:magneticHover={{ strength: 3, lift: 3 }}
        onclick={() => { activeId = ninja.id; }}
        onpointerenter={() => { hoveredId = ninja.id; }}
        onpointerleave={() => { if (hoveredId === ninja.id) hoveredId = ''; }}
        data-testid="squad-ninja-{ninja.id}"
        aria-pressed={isSelected}
        class="ninja-squad-card group relative flex flex-col items-center justify-end pt-3 pb-2 px-1.5 rounded-[14px] border transition-all duration-200 cursor-pointer overflow-hidden"
        style="
          background: {isSelected
            ? 'var(--theme-4gradient)'
            : 'linear-gradient(180deg, var(--am-key-top) 0%, var(--am-key-bottom) 100%)'};
          border-color: {isSelected ? 'rgba(255, 255, 255, 0.30)' : 'var(--am-line-strong)'};
          box-shadow: {isSelected
            ? '0 3px 0 color-mix(in srgb, var(--theme-grad-1) 68%, #0b0e14), 0 10px 20px -6px color-mix(in srgb, var(--theme-grad-2) 50%, transparent), inset 0 1px 0 rgba(255,255,255,0.38)'
            : 'var(--am-key-shadow-sm)'};
        "
      >
        <div
          class="pointer-events-none absolute inset-x-2 bottom-7 h-10 rounded-full blur-lg transition-opacity duration-300 {isAction ? 'opacity-40' : 'opacity-10'}"
          style="background: {isSelected ? '#ffffff' : 'var(--theme-4gradient)'};"
          aria-hidden="true"
        ></div>

        <div class="relative z-10 h-20 sm:h-24 flex items-end justify-center">
          <img
            src={isAction ? ninja.actionSrc : ninja.frontSrc}
            alt="{ninja.name} — {ninja.role}"
            class="h-20 sm:h-24 w-auto object-contain select-none transition-transform duration-300 {idx % 2 === 0 ? 'ninja-float-kinetic' : 'ninja-float-delayed'} group-hover:scale-110 drop-shadow-[0_8px_12px_rgba(0,0,0,0.35)]"
            loading="lazy"
          />
        </div>

        <span
          class="relative z-10 mt-1.5 text-[10.5px] font-bold tracking-tight truncate w-full text-center"
          style="color: {isSelected ? '#ffffff' : 'var(--am-ink)'};"
        >
          {ninja.name}
        </span>
      </button>
    {/each}
  </div>
</section>
