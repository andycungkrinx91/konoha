<script lang="ts">
  let {
    mode = 'header',
    filterType = 'all',
    filterState = 'all',
    villageMotionMode = 'auto',
    isCombatFormation = false,
    zoomLevel = 1,
    spiderFlipCount = 0,
    stateCounts = {} as Record<string, number>,
    onFilterType = (() => {}) as (t: string) => void,
    onFilterState = (() => {}) as (s: string) => void,
    onMotionMode = (() => {}) as (m: 'auto' | 'idle' | 'run' | 'jump' | 'combat') => void,
    onFlip = (() => {}) as () => void,
    onZoomIn = (() => {}) as () => void,
    onZoomOut = (() => {}) as () => void,
    onReset = (() => {}) as () => void
  }: Record<string, any> = $props();
</script>

{#if mode === 'header'}
  <div class="p-3 border-b flex flex-wrap items-center justify-between gap-2 glass-frost z-20 relative" style="border-color: var(--color-border);">
    <div class="flex flex-wrap items-center gap-1.5">
      {#each [{ id: 'all', label: 'All Grounds' }, { id: 'agent', label: 'Ninjas' }, { id: 'client', label: 'Clients' }, { id: 'tool', label: 'Weapons' }] as tab}
        <button
          type="button"
          onclick={() => onFilterType(tab.id)}
          class="px-2.5 py-1 rounded-[4px] text-[11px] font-bold transition-colors cursor-pointer {filterType === tab.id ? 'text-white' : ''}"
          style={filterType === tab.id ? 'background: var(--theme-4gradient);' : 'color: var(--color-text-muted);'}
        >{tab.label}</button>
      {/each}
      <select
        aria-label="Filter by execution state"
        data-testid="activity-state-filter"
        value={filterState}
        onchange={(e) => onFilterState((e.currentTarget as HTMLSelectElement).value)}
        class="px-2 py-1 rounded-[4px] border text-[11px] font-mono font-bold theme-bg-surface cursor-pointer"
        style="border-color: var(--color-border); color: var(--color-text);"
      >
        <option value="all">All States</option>
        <option value="queued">queued ({stateCounts?.queued ?? 0})</option>
        <option value="running">running ({stateCounts?.running ?? 0})</option>
        <option value="completed">completed ({stateCounts?.completed ?? 0})</option>
        <option value="failed">failed ({stateCounts?.failed ?? 0})</option>
        <option value="paused">paused ({stateCounts?.paused ?? 0})</option>
        <option value="awaiting-approval">awaiting-approval ({stateCounts?.['awaiting-approval'] ?? 0})</option>
      </select>
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      <div class="inline-flex items-center gap-0.5 rounded-[5px] border p-0.5 theme-bg-surface" style="border-color: var(--color-border);">
        {#each [
          { id: 'auto' as const, label: 'Auto' },
          { id: 'run' as const, label: 'Run' },
          { id: 'jump' as const, label: 'Jump' },
          { id: 'combat' as const, label: 'Dash' }
        ] as motionTab (motionTab.id)}
          <button
            type="button"
            onclick={() => onMotionMode(motionTab.id)}
            data-testid="village-motion-{motionTab.id}"
            class="px-2 py-0.5 rounded-[4px] text-[10.5px] font-bold transition-colors cursor-pointer {villageMotionMode === motionTab.id ? 'text-white' : ''}"
            style={villageMotionMode === motionTab.id ? 'background: var(--theme-4gradient);' : 'color: var(--color-text-muted);'}
          >{motionTab.label}</button>
        {/each}
      </div>
      <button
        type="button"
        onclick={onFlip}
        class="px-2.5 py-1 rounded-[4px] border text-[11px] font-extrabold cursor-pointer theme-bg-surface"
        style="border-color: var(--color-primary); color: var(--color-primary);"
        data-testid="spider-flip-btn"
      >
        {isCombatFormation ? 'Combat Drill' : 'Village Patrol'}
      </button>
      <button type="button" onclick={onZoomOut} class="w-7 h-7 rounded-[4px] border flex items-center justify-center text-xs font-bold cursor-pointer theme-bg-surface" style="border-color: var(--color-border); color: var(--color-text);" aria-label="Zoom out" data-testid="spider-zoom-out">−</button>
      <span class="text-[11px] font-mono font-bold px-2" style="color: var(--color-text);" data-testid="spider-zoom-level">{Math.round(zoomLevel * 100)}%</span>
      <button type="button" onclick={onZoomIn} class="w-7 h-7 rounded-[4px] border flex items-center justify-center text-xs font-bold cursor-pointer theme-bg-surface" style="border-color: var(--color-border); color: var(--color-text);" aria-label="Zoom in" data-testid="spider-zoom-in">+</button>
      <button type="button" onclick={onReset} class="px-2.5 py-1 rounded-[4px] border text-[11px] font-bold cursor-pointer theme-bg-surface" style="border-color: var(--color-border); color: var(--color-text-muted);" data-testid="spider-reset-view">Reset View</button>
    </div>
  </div>
{:else}
  <div class="px-4 py-2.5 border-t flex flex-wrap items-center justify-between gap-3 text-[11px] glass-frost" style="border-color: var(--color-border); color: var(--color-text-muted);">
    <div class="flex flex-wrap items-center gap-4 font-semibold">
      <span style="color: var(--theme-focus);">2D Ninja Station</span>
      <span style="color: var(--theme-success);">West Gate Client</span>
      <span style="color: var(--theme-link);">Armory Weapon Tool</span>
    </div>
    <div class="font-mono font-bold" data-testid="spider-flip-status">
      Formation: {isCombatFormation ? 'COMBAT DRILL' : 'VILLAGE PATROL'} · Shifts: {spiderFlipCount}
    </div>
  </div>
{/if}
