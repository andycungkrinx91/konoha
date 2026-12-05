<script lang="ts">
  import { fade } from 'svelte/transition';
  import { motionDuration } from '#lib/shared/motion/index.ts';
  import { themeState } from '#lib/state/themeState.svelte.ts';
  import SpiderCanvas from './SpiderCanvas.svelte';
  import AgentActivityInspector from './AgentActivityInspector.svelte';

  const isDark = $derived(themeState.currentMode === 'dark');

  function portalToBody(node: HTMLElement) {
    if (typeof document === 'undefined' || !document.body) return {};
    document.body.appendChild(node);
    return {
      destroy() {
        if (node.parentNode) {
          node.parentNode.removeChild(node);
        }
      }
    };
  }

  let {
    snapshot = null,
    visibleNodes = [],
    visibleEdges = [],
    spiderLegs = [],
    selectedNodeId = 'agent:sannin',
    selectedNode = null,
    detailCardOpen = false,
    filterType = 'all',
    zoomLevel = 1,
    renderedZoom = 1,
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
    activeDash = null,
    dashTrail = [],
    screenShake = { x: 0, y: 0, active: false },
    tokenParticles = [],
    tokenCallouts = [],
    landingDustPuffs = [],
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
    onGroundClick = (() => {}) as (e?: any) => void,
    onToggleDetailCard = (() => {}) as (e?: any) => void,
    onClose = (() => {}) as (e?: any) => void,
    closeBtnRef = $bindable(null)
  }: Record<string, any> = $props();
</script>

<div
  use:portalToBody
  transition:fade={{ duration: motionDuration(180) }}
  role="dialog"
  aria-modal="true"
  aria-label={isDark ? 'Full Screen Konoha Night Mission Village' : 'Full Screen Konoha Village'}
  data-testid="activity-fullscreen-modal"
  data-night-atmosphere={isDark ? 'true' : 'false'}
  data-theme-mode={themeState.currentMode}
  data-active-theme={themeState.currentTheme}
  class="fixed inset-0 z-[200] w-[100vw] h-[100dvh] overflow-clip select-none"
  style="background: var(--am-canvas, var(--color-bg)); color: var(--color-text); overflow: clip;"
>
  <!-- Edge-to-Edge 100vw/100dvh Living Konoha Village Stage following chosen theme -->
  <div class="absolute inset-0 w-full h-full overflow-clip">
    <SpiderCanvas
      isModal={true}
      nightMode={isDark}
      {visibleNodes}
      {visibleEdges}
      {spiderLegs}
      {selectedNodeId}
      {reducedMotion}
      zoomLevel={renderedZoom}
      {panX}
      {panY}
      {isPanning}
      {spiderFlipped}
      {villageTime}
      {villageMotionMode}
      {spiderScaleVal}
      {spiderFlipAngleVal}
      {activeDash}
      {dashTrail}
      {screenShake}
      {tokenParticles}
      {tokenCallouts}
      {landingDustPuffs}
      {onWheel}
      {onPointerDown}
      {onPointerMove}
      {onPointerUp}
      {onSelectNode}
      {onGroundClick}
      {onTriggerSpiderFlip}
    />
  </div>

  <!-- Theme-Adaptive Edge Vignette Overlay -->
  <div
    aria-hidden="true"
    data-testid="village-night-vignette"
    class="pointer-events-none absolute inset-0 z-10"
    style={isDark
      ? 'background: radial-gradient(ellipse 76% 72% at 50% 48%, rgba(5, 8, 17, 0) 42%, rgba(4, 7, 15, 0.42) 78%, rgba(2, 4, 10, 0.84) 100%);'
      : 'background: radial-gradient(ellipse 80% 76% at 50% 48%, transparent 54%, color-mix(in srgb, var(--theme-grad-1, #0284c7) 7%, transparent) 84%, color-mix(in srgb, var(--am-ink, #1f2733) 12%, transparent) 100%);'}
  ></div>

  <!-- Floating Top HUD Bar (Non-obstructive, zero clipping across 1280px+) -->
  <div class="pointer-events-none absolute top-0 inset-x-0 z-20 p-2.5 sm:p-3 flex flex-wrap items-start justify-between gap-2">
    <div
      class="pointer-events-auto flex flex-wrap items-center gap-3 px-3.5 py-2 rounded-[10px] border max-w-full shadow-lg"
      style="background: var(--am-glass-card-bg, var(--color-surface)); border-color: var(--color-border); color: var(--color-text);"
    >
      <h2 class="text-xs sm:text-[13px] font-black tracking-tight whitespace-nowrap" style="color: var(--color-text);">
        {isDark ? 'Konoha Night Mission Village' : 'Konoha Village'}
      </h2>
      {#if snapshot?.summary}
        <div
          class="hidden lg:flex items-center gap-3 text-[11px] font-mono pl-3 border-l"
          style="color: var(--color-text-muted); border-color: var(--color-border);"
          data-testid="fullscreen-clean-counters"
        >
          <span>Ninjas: <strong style="color: var(--color-text);">{snapshot.summary.active_live_agents ?? snapshot.summary.active_agents}/{snapshot.summary.total_agents}</strong></span>
          <span>Weapons: <strong style="color: var(--color-text);">{snapshot.summary.active_tools}/{snapshot.summary.total_tools}</strong></span>
          <span>Clients: <strong style="color: var(--color-text);">{snapshot.summary.connected_clients}/{snapshot.summary.total_clients}</strong></span>
          <span style="color: var(--theme-warning);">Saved: <strong>{(snapshot.summary.recent_tokens_saved || 0).toLocaleString()} tok</strong></span>
        </div>
      {/if}
    </div>

    <div
      class="pointer-events-auto flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-[10px] border max-w-full shadow-lg"
      style="background: var(--am-glass-card-bg, var(--color-surface)); border-color: var(--color-border); color: var(--color-text);"
    >
      <div class="hidden sm:flex items-center gap-1">
        {#each [{ id: 'all', label: 'All' }, { id: 'agent', label: 'Ninjas' }, { id: 'client', label: 'Clients' }, { id: 'tool', label: 'Weapons' }] as tab}
          <button
            type="button"
            onclick={() => onSetFilterType(tab.id)}
            class="px-2 py-1 rounded-[5px] text-[11px] font-bold transition-colors cursor-pointer"
            style={filterType === tab.id ? 'background: var(--theme-4gradient); color: #ffffff;' : 'background: transparent; color: var(--color-text-muted);'}
          >{tab.label}</button>
        {/each}
      </div>

      <div class="hidden 2xl:flex items-center gap-0.5 rounded-[6px] border p-0.5" style="border-color: var(--color-border); background: var(--am-well-bg, var(--color-bg));">
        {#each [{ id: 'auto', label: 'Auto' }, { id: 'run', label: 'Run' }, { id: 'jump', label: 'Jump' }, { id: 'combat', label: 'Dash' }] as m}
          <button
            type="button"
            onclick={() => onSetVillageMotionMode(m.id)}
            class="px-2 py-0.5 rounded-[4px] text-[10.5px] font-bold transition-colors cursor-pointer"
            style={villageMotionMode === m.id ? 'background: var(--theme-4gradient); color: #ffffff;' : 'background: transparent; color: var(--color-text-muted);'}
          >{m.label}</button>
        {/each}
      </div>

      <button
        type="button"
        onclick={onTriggerSpiderFlip}
        class="px-2.5 py-1 rounded-[5px] border text-[11px] font-extrabold cursor-pointer"
        style="background: var(--am-well-bg, var(--color-surface)); border-color: color-mix(in srgb, var(--theme-focus) 55%, var(--color-border)); color: var(--theme-focus);"
        data-testid="fullscreen-spider-flip-btn"
      >
        {spiderFlipped ? 'Combat Formation' : 'Village Patrol'}
      </button>

      <div class="flex items-center gap-1">
        <button
          type="button"
          onclick={onZoomOut}
          class="w-7 h-7 rounded-[5px] border flex items-center justify-center text-xs font-bold cursor-pointer"
          style="border-color: var(--color-border); background: var(--am-well-bg, var(--color-surface)); color: var(--color-text);"
          aria-label="Zoom out"
          data-testid="fullscreen-zoom-out"
        >−</button>
        <span class="text-[11px] font-mono font-bold px-1 min-w-[40px] text-center" style="color: var(--color-text);" data-testid="fullscreen-zoom-level">{Math.round(zoomLevel * 100)}%</span>
        <button
          type="button"
          onclick={onZoomIn}
          class="w-7 h-7 rounded-[5px] border flex items-center justify-center text-xs font-bold cursor-pointer"
          style="border-color: var(--color-border); background: var(--am-well-bg, var(--color-surface)); color: var(--color-text);"
          aria-label="Zoom in"
          data-testid="fullscreen-zoom-in"
        >+</button>
        <button
          type="button"
          onclick={onResetViewport}
          class="px-2 py-1 rounded-[5px] border text-[11px] font-bold cursor-pointer"
          style="border-color: var(--color-border); background: var(--am-well-bg, var(--color-surface)); color: var(--color-text-muted);"
          data-testid="fullscreen-zoom-reset"
        >Reset</button>
      </div>

      <button
        type="button"
        onclick={onToggleDetailCard}
        class="px-2.5 py-1 rounded-[5px] border text-[11px] font-bold cursor-pointer"
        style={detailCardOpen
          ? 'background: color-mix(in srgb, var(--theme-focus) 18%, var(--am-well-bg, var(--color-surface))); border-color: var(--theme-focus); color: var(--theme-focus);'
          : 'background: var(--am-well-bg, var(--color-surface)); border-color: var(--color-border); color: var(--color-text);'}
        data-testid="fullscreen-detail-toggle"
        aria-expanded={detailCardOpen}
      >
        {detailCardOpen ? 'Hide Card' : 'Details'}
      </button>

      <button
        type="button"
        bind:this={closeBtnRef}
        onclick={onClose}
        class="px-2.5 py-1 rounded-[5px] border text-xs font-extrabold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
        style="border-color: color-mix(in srgb, var(--theme-focus) 45%, var(--color-border)); background: var(--am-surface, var(--color-surface)); color: var(--color-text);"
        data-testid="activity-fullscreen-close"
        aria-label="Exit Full Screen"
      >
        <span>Exit (Esc)</span>
      </button>
    </div>
  </div>

  <!-- Floating Bottom Hint Strip -->
  <div class="pointer-events-none absolute bottom-3 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-2">
    <div
      class="px-3 py-1.5 rounded-[8px] border text-[11px] shadow-md"
      style="background: var(--am-glass-card-bg, var(--color-surface)); border-color: var(--color-border); color: var(--color-text-muted);"
    >
      Click a ninja to zoom &amp; inspect · Click ground to zoom out · Drag to pan · Scroll to zoom
    </div>
    <div
      class="px-3 py-1.5 rounded-[8px] border text-[11px] font-mono font-bold shadow-md"
      style="background: var(--am-glass-card-bg, var(--color-surface)); border-color: var(--color-border); color: var(--color-text);"
    >
      Formation: {spiderFlipped ? 'COMBAT DRILL' : 'VILLAGE PATROL'} · Shifts: {spiderFlipCount}
    </div>
  </div>

  <!-- Slide-In Character Detail Card (Clipped in overflow-hidden layer so offscreen card never expands modal scrollWidth) -->
  <div class="pointer-events-none absolute inset-0 z-30 overflow-hidden">
    <aside
      aria-label="Agent Mission Detail Card"
      aria-hidden={!detailCardOpen}
      inert={!detailCardOpen}
      data-testid="fullscreen-detail-card"
      data-open={detailCardOpen ? 'true' : 'false'}
      class="absolute top-[64px] right-4 bottom-14 w-[min(390px,calc(100vw-2rem))] rounded-[14px] border flex flex-col overflow-hidden shadow-2xl transition-all duration-300 ease-out {detailCardOpen ? 'translate-x-0 opacity-100 pointer-events-auto' : 'translate-x-[calc(100%+2rem)] opacity-0 pointer-events-none'}"
      style="contain: layout paint; background: var(--am-surface, var(--color-surface)); border-color: color-mix(in srgb, var(--theme-grad-1) 36%, var(--color-border)); color: var(--color-text);"
    >
      <div class="px-4 py-2.5 border-b flex items-center justify-between gap-2 shrink-0" style="border-color: var(--color-border); background: var(--am-well-bg, var(--color-bg));">
        <span class="text-[11px] font-mono font-bold uppercase tracking-wider" style="color: var(--theme-focus);">
          Mission Dossier
        </span>
        <button
          type="button"
          onclick={onGroundClick}
          class="px-2.5 py-1 rounded-[5px] border text-[11px] font-bold cursor-pointer"
          style="border-color: var(--color-border); background: var(--color-surface); color: var(--color-text);"
          data-testid="fullscreen-detail-close"
        >
          Zoom Out
        </button>
      </div>
      <div class="flex-1 overflow-y-auto p-3.5" data-testid="activity-fullscreen-inspector">
        <AgentActivityInspector
          {selectedNode}
          recentCalls={snapshot?.recent_calls || []}
          tasks={snapshot?.tasks || []}
          {lastUpdated}
          {reducedMotion}
          {formatRelativeTime}
        />
      </div>
    </aside>
  </div>
</div>
