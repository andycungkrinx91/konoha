<script>
  /**
   * NinjaSquadBar.svelte — Interactive animated 9-ninja anime-film stage for the Dashboard console.
   * Showcases every ninja character model with staggered kinetic choreography, hover action lunges,
   * and 4-color gradient chakra auras.
   */
  import { NINJA_ROSTER } from './ninjaRoster.js';
  import { motionReveal, magneticHover } from '#lib/shared/motion/index.js';

  let activeId = $state('01_sannin');
  let hoveredId = $state('');

  const selectedNinja = $derived(
    NINJA_ROSTER.find((n) => n.id === activeId) || NINJA_ROSTER[0]
  );
</script>

<section
  use:motionReveal={{ y: 20, duration: 480, staggerSelector: '.ninja-squad-card', staggerMs: 45 }}
  data-testid="dashboard-ninja-squad-stage"
  class="glass-card-3d rounded-[5px] border p-5 relative overflow-hidden"
  style="border-color: color-mix(in srgb, var(--theme-grad-2) 32%, var(--color-border));"
>
  <div
    class="pointer-events-none absolute top-0 left-0 right-0 h-1 animate-gradient-flow"
    style="background: var(--theme-4gradient-bar);"
    aria-hidden="true"
  ></div>

  <div class="relative z-10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
    <div class="space-y-0.5">
      <div class="inline-flex items-center gap-2 text-[10px] font-mono font-bold uppercase tracking-widest" style="color: var(--theme-focus);">
        <span class="w-2 h-2 rounded-full animate-pulse" style="background: var(--theme-4gradient);"></span>
        <span>Shinobi Live Ensemble · 9 Active Models</span>
      </div>
      <h3 class="text-base sm:text-lg font-extrabold tracking-tight" style="color: var(--color-text);">
        {selectedNinja.name} — <span style="color: var(--theme-focus);">{selectedNinja.role}</span>
      </h3>
    </div>
    <p class="text-xs font-medium max-w-md" style="color: var(--color-text-muted);">
      {selectedNinja.tagline}
    </p>
  </div>

  <div class="relative z-10 grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2.5">
    {#each NINJA_ROSTER as ninja, idx (ninja.id)}
      {@const isSelected = activeId === ninja.id}
      {@const isAction = hoveredId === ninja.id || isSelected}
      <button
        type="button"
        use:magneticHover={{ strength: 4, lift: 4 }}
        onclick={() => { activeId = ninja.id; }}
        onpointerenter={() => { hoveredId = ninja.id; }}
        onpointerleave={() => { if (hoveredId === ninja.id) hoveredId = ''; }}
        data-testid="squad-ninja-{ninja.id}"
        aria-pressed={isSelected}
        class="ninja-squad-card group relative flex flex-col items-center justify-end pt-3 pb-2 px-1.5 rounded-[5px] border transition-all duration-300 cursor-pointer overflow-hidden"
        style="
          background: {isSelected
            ? 'linear-gradient(155deg, color-mix(in srgb, var(--theme-grad-1) 24%, var(--theme-surface)) 0%, color-mix(in srgb, var(--theme-grad-3) 18%, var(--theme-surface)) 55%, color-mix(in srgb, var(--theme-grad-4) 22%, var(--theme-surface)) 100%)'
            : 'linear-gradient(165deg, color-mix(in srgb, var(--theme-surface) 92%, transparent) 0%, color-mix(in srgb, var(--theme-grad-2) 8%, var(--theme-surface)) 100%)'};
          border-color: {isSelected
            ? 'color-mix(in srgb, var(--theme-grad-1) 68%, var(--color-border))'
            : 'color-mix(in srgb, var(--theme-grad-2) 22%, var(--color-border))'};
          box-shadow: {isSelected
            ? '0 10px 24px -6px color-mix(in srgb, var(--theme-grad-1) 42%, transparent)'
            : 'none'};
        "
      >
        <div
          class="pointer-events-none absolute inset-x-2 bottom-7 h-10 rounded-full blur-lg transition-opacity duration-300 {isAction ? 'opacity-45' : 'opacity-15'}"
          style="background: var(--theme-4gradient);"
          aria-hidden="true"
        ></div>

        <div class="relative z-10 h-20 sm:h-24 flex items-end justify-center">
          <img
            src={isAction ? ninja.actionSrc : ninja.frontSrc}
            alt="{ninja.name} — {ninja.role}"
            class="h-20 sm:h-24 w-auto object-contain select-none transition-transform duration-300 {idx % 2 === 0 ? 'ninja-float-kinetic' : 'ninja-float-delayed'} group-hover:scale-110 drop-shadow-[0_8px_12px_rgba(0,0,0,0.4)]"
            loading="lazy"
          />
        </div>

        <span
          class="relative z-10 mt-1.5 text-[10px] font-bold tracking-tight truncate w-full text-center"
          style="color: {isSelected ? 'var(--theme-focus)' : 'var(--color-text)'};"
        >
          {ninja.name}
        </span>

        <span
          aria-hidden="true"
          class="mt-1 h-[2px] rounded-full transition-all duration-300 {isSelected ? 'w-8 opacity-100' : 'w-0 opacity-0 group-hover:w-5 group-hover:opacity-60'}"
          style="background: var(--theme-4gradient-bar);"
        ></span>
      </button>
    {/each}
  </div>
</section>
