<script lang="ts">
  import { fade } from 'svelte/transition';
  import { motionDuration } from '#lib/shared/motion/index.ts';
  import SpiderCanvas from './SpiderCanvas.svelte';
  import AgentActivityInspector from './AgentActivityInspector.svelte';

  let {
    snapshot = null,
    visibleNodes = [],
    visibleEdges = [],
    spiderLegs = [],
    selectedNodeId = 'agent:sannin',
    selectedNode = null,
    filterType = 'all',
    zoomLevel = 1,
    panX = 0,
    panY = 0,
    isPanning = false,
    reducedMotion = false,
    spiderFlipped = false,
    spiderFlipCount = 0,
    villageTime = 0,
    villageMotionMode = 'auto',
    spiderScaleVal = 1,
    spiderFlipAngleVal = 0,
    lastUpdated = null,
    formatRelativeTime = (ts: any) => ts,
    onSetFilterType = (() => {}) as (t: any) => void,
    onSetVillageMotionMode = (() => {}) as (m: any) => void,
    onTriggerSpiderFlip = (() => {}) as (e?: any) => void,
    onZoomIn = (() => {}) as (e?: any) => void,
    onZoomOut = (() => {}) as (e?: any) => void,
    onResetViewport = (() => {}) as (e?: any) => void,
    onWheel = (() => {}) as (e?: any) => void,
    onPointerDown = (() => {}) as (e?: any) => void,
    onPointerMove = (() => {}) as (e?: any) => void,
    onPointerUp = (() => {}) as (e?: any) => void,
    onSelectNode = (() => {}) as (n?: any, e?: any) => void,
    onClose = (() => {}) as (e?: any) => void,
    closeBtnRef = $bindable(null)
  }: Record<string, any> = $props();
</script>

<div
  transition:fade={{ duration: motionDuration(180) }}
  role="dialog"
  aria-modal="true"
  aria-label="Full Screen Konoha Village Live Activity"
  data-testid="activity-fullscreen-modal"
  class="fixed inset-0 z-[120] w-screen h-[100dvh] flex flex-col select-none konoha-modal-enter"
  style="background: var(--color-bg); color: var(--color-text);"
>
  <div class="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-3 glass-overlay z-30" style="border-color: var(--color-border);">
    <div class="flex flex-wrap items-center gap-3">
      <div class="flex items-center gap-2">
        <span class="w-2.5 h-2.5 rounded-full {snapshot?.summary?.runtime_state === 'executing' ? 'animate-ping' : ''}" style="background: {snapshot?.summary?.runtime_state === 'executing' ? 'var(--theme-success)' : 'var(--theme-grad-1)'};"></span>
        <h2 class="text-sm sm:text-base font-black tracking-tight" style="color: var(--color-text);">Konoha Village — Full Screen Live View</h2>
      </div>
      {#if snapshot?.summary}
        <div class="hidden md:flex items-center gap-2 text-[11px] font-mono">
          <span class="px-2 py-0.5 rounded-[4px] border" style="border-color: var(--color-border);">Ninjas: <strong>{snapshot.summary.active_agents}/{snapshot.summary.total_agents}</strong></span>
          <span class="px-2 py-0.5 rounded-[4px] border" style="border-color: var(--color-border);">Weapons: <strong>{snapshot.summary.active_tools}/{snapshot.summary.total_tools}</strong></span>
          <span class="px-2 py-0.5 rounded-[4px] border" style="border-color: var(--color-border);">Clients: <strong>{snapshot.summary.connected_clients}/{snapshot.summary.total_clients}</strong></span>
          <span class="px-2 py-0.5 rounded-[4px] border" style="border-color: var(--color-border);">Saved: <strong>{(snapshot.summary.recent_tokens_saved || 0).toLocaleString()} tok</strong></span>
        </div>
      {/if}
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <div class="flex items-center gap-1">
        {#each [{ id: 'all', label: 'All' }, { id: 'agent', label: 'Ninjas' }, { id: 'client', label: 'Clients' }, { id: 'tool', label: 'Weapons' }] as tab}
          <button
            type="button"
            onclick={() => onSetFilterType(tab.id)}
            class="px-2.5 py-1 rounded-[4px] text-[11px] font-bold transition-colors cursor-pointer {filterType === tab.id ? 'text-white' : ''}"
            style={filterType === tab.id ? 'background: var(--theme-4gradient);' : 'color: var(--color-text-muted);'}
          >{tab.label}</button>
        {/each}
      </div>

      <div class="flex items-center gap-1 rounded-[5px] border p-0.5 theme-bg-surface" style="border-color: var(--color-border);">
        {#each [{ id: 'auto', label: 'Auto' }, { id: 'run', label: 'Run' }, { id: 'jump', label: 'Jump' }, { id: 'combat', label: 'Dash' }] as m}
          <button
            type="button"
            onclick={() => onSetVillageMotionMode(m.id)}
            class="px-2 py-0.5 rounded-[4px] text-[10.5px] font-bold transition-colors cursor-pointer {villageMotionMode === m.id ? 'text-white' : ''}"
            style={villageMotionMode === m.id ? 'background: var(--theme-4gradient);' : 'color: var(--color-text-muted);'}
          >{m.label}</button>
        {/each}
      </div>

      <button
        type="button"
        onclick={onTriggerSpiderFlip}
        class="px-3 py-1 rounded-[4px] border text-[11px] font-extrabold cursor-pointer theme-bg-surface"
        style="border-color: var(--color-primary); color: var(--color-primary);"
        data-testid="fullscreen-spider-flip-btn"
      >
        {spiderFlipped ? 'Combat Formation' : 'Village Patrol'}
      </button>

      <div class="flex items-center gap-1">
        <button type="button" onclick={onZoomOut} class="w-7 h-7 rounded-[4px] border flex items-center justify-center text-xs font-bold cursor-pointer theme-bg-surface" style="border-color: var(--color-border); color: var(--color-text);" aria-label="Zoom out" data-testid="fullscreen-zoom-out">−</button>
        <span class="text-[11px] font-mono font-bold px-1.5" data-testid="fullscreen-zoom-level">{Math.round(zoomLevel * 100)}%</span>
        <button type="button" onclick={onZoomIn} class="w-7 h-7 rounded-[4px] border flex items-center justify-center text-xs font-bold cursor-pointer theme-bg-surface" style="border-color: var(--color-border); color: var(--color-text);" aria-label="Zoom in" data-testid="fullscreen-zoom-in">+</button>
        <button type="button" onclick={onResetViewport} class="px-2 py-1 rounded-[4px] border text-[11px] font-bold cursor-pointer theme-bg-surface" style="border-color: var(--color-border); color: var(--color-text-muted);" data-testid="fullscreen-zoom-reset">Reset</button>
      </div>

      <button
        type="button"
        bind:this={closeBtnRef}
        onclick={onClose}
        class="btn-3d px-3 py-1.5 rounded-[4px] border text-xs font-extrabold flex items-center gap-1.5 cursor-pointer"
        style="background: var(--color-surface); border-color: var(--color-border); color: var(--color-text);"
        data-testid="activity-fullscreen-close"
        aria-label="Exit Full Screen"
      >
        <span>Exit Full Screen (Esc)</span>
      </button>
    </div>
  </div>

  <div class="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden">
    <div class="lg:col-span-8 xl:col-span-9 h-full w-full relative overflow-hidden flex flex-col justify-between">
      <div class="flex-1 min-h-0 w-full flex items-center justify-center">
        <SpiderCanvas
          isModal={true}
          {visibleNodes}
          {visibleEdges}
          {spiderLegs}
          {selectedNodeId}
          {reducedMotion}
          {zoomLevel}
          {panX}
          {panY}
          {isPanning}
          {spiderFlipped}
          {villageTime}
          {villageMotionMode}
          {spiderScaleVal}
          {spiderFlipAngleVal}
          {onWheel}
          {onPointerDown}
          {onPointerMove}
          {onPointerUp}
          {onSelectNode}
          {onTriggerSpiderFlip}
        />
      </div>
      <div class="px-4 py-2 border-t flex flex-wrap items-center justify-between gap-2 text-[11px] glass-frost" style="border-color: var(--color-border); color: var(--color-text-muted);">
        <span>Drag to pan · Scroll or use +/− to zoom · Click any Ninja, Armory Weapon, or Client Gatepost to inspect telemetry</span>
        <span class="font-mono font-bold">Formation: {spiderFlipped ? 'COMBAT DRILL' : 'VILLAGE PATROL'} · Shifts: {spiderFlipCount}</span>
      </div>
    </div>
    <div class="lg:col-span-4 xl:col-span-3 h-full overflow-y-auto border-t lg:border-t-0 lg:border-l p-4 theme-bg-surface" style="border-color: var(--color-border);" data-testid="activity-fullscreen-inspector">
      <AgentActivityInspector
        {selectedNode}
        recentCalls={snapshot?.recent_calls || []}
        tasks={snapshot?.tasks || []}
        {lastUpdated}
        {reducedMotion}
        {formatRelativeTime}
      />
    </div>
  </div>
</div>
