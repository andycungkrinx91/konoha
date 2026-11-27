<script lang="ts">
  import {
    ISLAND_DEFINITIONS,
    resolveAgentOperationalState,
    resolveIslandForAgent,
    type CameraPresetId,
    type IslandId
  } from './islandLayout.ts';

  let {
    agentNodes = [] as any[],
    activePreset = 'overview' as CameraPresetId,
    onSelectIsland = (() => {}) as (id: IslandId) => void,
    onSelectOverview = (() => {}) as () => void
  }: {
    agentNodes?: any[];
    activePreset?: CameraPresetId;
    onSelectIsland?: (id: IslandId) => void;
    onSelectOverview?: () => void;
  } = $props();

  const islandCards = $derived(
    ISLAND_DEFINITIONS.map((island) => {
      const matched = agentNodes.filter(
        (n) => n?.type === 'agent' && resolveIslandForAgent(n.key || n.id, n.island || n.squad) === island.id
      );
      const workingCount = matched.filter((n) => resolveAgentOperationalState(n) === 'working').length;
      const memberLabels = island.members.map((slug) => `@${slug}`).join(' · ');
      return {
        island,
        workingCount,
        totalCount: Math.max(island.members.length, matched.length),
        memberLabels
      };
    })
  );
</script>

<nav
  aria-label="Division Island Quick Jump"
  class="pointer-events-auto flex flex-wrap items-stretch justify-center gap-2 max-w-full"
  data-testid="team-quick-jump-bar"
>
  <button
    type="button"
    onclick={onSelectOverview}
    data-testid="team-jump-overview"
    data-active={activePreset === 'overview' ? 'true' : 'false'}
    class="px-3 py-2 rounded-[10px] border text-left transition-all cursor-pointer flex flex-col justify-between min-w-[92px] shadow-md"
    style="background: {activePreset === 'overview' ? 'color-mix(in srgb, var(--theme-focus) 16%, var(--am-surface, var(--color-surface)))' : 'var(--am-glass-card-bg, var(--color-surface))'}; border-color: {activePreset === 'overview' ? 'var(--theme-focus)' : 'var(--color-border)'};"
  >
    <span class="text-[10px] font-black uppercase tracking-wider" style="color: var(--theme-focus);">Vista</span>
    <span class="text-[11.5px] font-extrabold" style="color: var(--color-text);">Overview</span>
  </button>

  {#each islandCards as card (card.island.id)}
    {@const isActive = activePreset === card.island.id}
    <button
      type="button"
      onclick={() => onSelectIsland(card.island.id)}
      data-testid="team-jump-{card.island.id}"
      data-active={isActive ? 'true' : 'false'}
      class="px-3 py-2 rounded-[10px] border text-left transition-all cursor-pointer min-w-[148px] max-w-[196px] shadow-md"
      style="background: {isActive ? 'color-mix(in srgb, var(--theme-focus) 12%, var(--am-surface, var(--color-surface)))' : 'var(--am-glass-card-bg, var(--color-surface))'}; border-color: {isActive ? card.island.accent : 'var(--color-border)'}; border-top: 2px solid {card.island.accent};"
    >
      <div class="flex items-center justify-between gap-2">
        <span class="text-[11px] font-extrabold truncate" style="color: var(--color-text);">{card.island.title}</span>
        <span
          class="text-[10px] font-mono font-bold tabular-nums shrink-0"
          style="color: {card.workingCount > 0 ? 'var(--theme-success)' : 'var(--color-text-muted)'};"
        >
          {card.workingCount}/{card.totalCount}
        </span>
      </div>
      <div class="text-[9.5px] font-mono truncate mt-0.5" style="color: var(--color-text-muted);">
        {card.memberLabels}
      </div>
    </button>
  {/each}
</nav>
