<script lang="ts">
  import { fade } from 'svelte/transition';
  import { motionDuration } from '#lib/shared/motion/index.ts';
  import SpiderCanvas from './SpiderCanvas.svelte';
  import AgentActivityInspector from './AgentActivityInspector.svelte';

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
  aria-label="Full Screen Konoha Village Live Activity"
  data-testid="activity-fullscreen-modal"
  data-night-atmosphere="true"
  class="fixed inset-0 z-[200] w-[100vw] h-[100vh] h-[100dvh] overflow-clip select-none"
  style="background: #050811; color: #f8fafc; overflow: clip;"
>
  <!-- Edge-to-Edge 100vw/100vh Living Miniature Night Village Stage -->
  <div class="absolute inset-0 w-full h-full overflow-clip">
    <SpiderCanvas
      isModal={true}
      nightMode={true}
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
      {onWheel}
      {onPointerDown}
      {onPointerMove}
      {onPointerUp}
      {onSelectNode}
      {onGroundClick}
      {onTriggerSpiderFlip}
    />
  </div>

  <!-- Dark Edge Vignette Atmosphere Overlay -->
  <div
    aria-hidden="true"
    data-testid="village-night-vignette"
    class="pointer-events-none absolute inset-0 z-10"
    style="background: radial-gradient(ellipse 76% 72% at 50% 48%, rgba(5, 8, 17, 0) 42%, rgba(4, 7, 15, 0.42) 78%, rgba(2, 4, 10, 0.84) 100%);"
  ></div>

  <!-- Floating Top HUD Bar (Non-obstructive, zero clipping across 1280px–1440px+) -->
  <div class="pointer-events-none absolute top-0 inset-x-0 z-20 p-2.5 sm:p-3 flex flex-wrap items-start justify-between gap-2">
    <div
      class="pointer-events-auto flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-[10px] border max-w-full"
      style="background: rgba(9, 14, 26, 0.84); border-color: rgba(148, 163, 184, 0.24); backdrop-filter: blur(8px);"
    >
      <div class="flex items-center gap-2">
        <span
          class="w-2.5 h-2.5 rounded-full {snapshot?.summary?.runtime_state === 'executing' ? 'animate-ping' : ''}"
          style="background: {snapshot?.summary?.runtime_state === 'executing' ? '#34d399' : '#38bdf8'};"
        ></span>
        <h2 class="text-xs sm:text-[13px] font-black tracking-tight text-slate-50 whitespace-nowrap">Konoha Night Mission Village</h2>
      </div>
      {#if snapshot?.summary}
        <div class="hidden lg:flex items-center gap-1.5 text-[10.5px] font-mono text-slate-200">
          <span class="px-1.5 py-0.5 rounded-[5px] border border-slate-700/80 bg-slate-900/70">Ninjas: <strong>{snapshot.summary.active_live_agents ?? snapshot.summary.active_agents}/{snapshot.summary.total_agents}</strong></span>
          <span class="px-1.5 py-0.5 rounded-[5px] border border-slate-700/80 bg-slate-900/70">Weapons: <strong>{snapshot.summary.active_tools}/{snapshot.summary.total_tools}</strong></span>
          <span class="px-1.5 py-0.5 rounded-[5px] border border-slate-700/80 bg-slate-900/70">Clients: <strong>{snapshot.summary.connected_clients}/{snapshot.summary.total_clients}</strong></span>
          <span class="px-1.5 py-0.5 rounded-[5px] border border-amber-500/40 bg-slate-900/70 text-amber-200">Saved: <strong>{(snapshot.summary.recent_tokens_saved || 0).toLocaleString()} tok</strong></span>
        </div>
      {/if}
    </div>

    <div
      class="pointer-events-auto flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-[10px] border max-w-full"
      style="background: rgba(9, 14, 26, 0.84); border-color: rgba(148, 163, 184, 0.24); backdrop-filter: blur(8px);"
    >
      <div class="hidden sm:flex items-center gap-1">
        {#each [{ id: 'all', label: 'All' }, { id: 'agent', label: 'Ninjas' }, { id: 'client', label: 'Clients' }, { id: 'tool', label: 'Weapons' }] as tab}
          <button
            type="button"
            onclick={() => onSetFilterType(tab.id)}
            class="px-2 py-1 rounded-[5px] text-[11px] font-bold transition-colors cursor-pointer {filterType === tab.id ? 'text-white' : 'text-slate-300 hover:text-white'}"
            style={filterType === tab.id ? 'background: var(--theme-4gradient);' : 'background: transparent;'}
          >{tab.label}</button>
        {/each}
      </div>

      <div class="hidden 2xl:flex items-center gap-0.5 rounded-[6px] border border-slate-700/80 p-0.5 bg-slate-950/70">
        {#each [{ id: 'auto', label: 'Auto' }, { id: 'run', label: 'Run' }, { id: 'jump', label: 'Jump' }, { id: 'combat', label: 'Dash' }] as m}
          <button
            type="button"
            onclick={() => onSetVillageMotionMode(m.id)}
            class="px-2 py-0.5 rounded-[4px] text-[10.5px] font-bold transition-colors cursor-pointer {villageMotionMode === m.id ? 'text-white' : 'text-slate-300 hover:text-white'}"
            style={villageMotionMode === m.id ? 'background: var(--theme-4gradient);' : 'background: transparent;'}
          >{m.label}</button>
        {/each}
      </div>

      <button
        type="button"
        onclick={onTriggerSpiderFlip}
        class="px-2.5 py-1 rounded-[5px] border text-[11px] font-extrabold cursor-pointer bg-slate-900/90 text-sky-300 border-sky-500/50 hover:border-sky-400"
        data-testid="fullscreen-spider-flip-btn"
      >
        {spiderFlipped ? 'Combat Formation' : 'Village Patrol'}
      </button>

      <div class="flex items-center gap-1">
        <button
          type="button"
          onclick={onZoomOut}
          class="w-7 h-7 rounded-[5px] border border-slate-700 bg-slate-900/90 text-slate-100 flex items-center justify-center text-xs font-bold cursor-pointer hover:border-slate-500"
          aria-label="Zoom out"
          data-testid="fullscreen-zoom-out"
        >−</button>
        <span class="text-[11px] font-mono font-bold px-1 text-slate-100 min-w-[40px] text-center" data-testid="fullscreen-zoom-level">{Math.round(zoomLevel * 100)}%</span>
        <button
          type="button"
          onclick={onZoomIn}
          class="w-7 h-7 rounded-[5px] border border-slate-700 bg-slate-900/90 text-slate-100 flex items-center justify-center text-xs font-bold cursor-pointer hover:border-slate-500"
          aria-label="Zoom in"
          data-testid="fullscreen-zoom-in"
        >+</button>
        <button
          type="button"
          onclick={onResetViewport}
          class="px-2 py-1 rounded-[5px] border border-slate-700 bg-slate-900/90 text-slate-200 text-[11px] font-bold cursor-pointer hover:border-slate-500"
          data-testid="fullscreen-zoom-reset"
        >Reset</button>
      </div>

      <button
        type="button"
        onclick={onToggleDetailCard}
        class="px-2.5 py-1 rounded-[5px] border text-[11px] font-bold cursor-pointer {detailCardOpen ? 'bg-sky-950/90 border-sky-400/70 text-sky-200' : 'bg-slate-900/90 border-slate-700 text-slate-200 hover:border-slate-500'}"
        data-testid="fullscreen-detail-toggle"
        aria-expanded={detailCardOpen}
      >
        {detailCardOpen ? 'Hide Card' : 'Details'}
      </button>

      <button
        type="button"
        bind:this={closeBtnRef}
        onclick={onClose}
        class="px-2.5 py-1 rounded-[5px] border border-slate-600 bg-slate-900/95 text-slate-50 text-xs font-extrabold flex items-center gap-1.5 cursor-pointer hover:border-sky-400 whitespace-nowrap"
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
      class="px-3 py-1.5 rounded-[8px] border text-[11px] text-slate-300"
      style="background: rgba(9, 14, 26, 0.78); border-color: rgba(148, 163, 184, 0.2);"
    >
      Click a ninja to zoom &amp; inspect · Click ground to zoom out · Drag to pan · Scroll to zoom
    </div>
    <div
      class="px-3 py-1.5 rounded-[8px] border text-[11px] font-mono font-bold text-slate-200"
      style="background: rgba(9, 14, 26, 0.78); border-color: rgba(148, 163, 184, 0.2);"
    >
      Formation: {spiderFlipped ? 'COMBAT DRILL' : 'VILLAGE PATROL'} · Shifts: {spiderFlipCount}
    </div>
  </div>

  <!-- Slide-In Character Detail Card (Opens smoothly on character click; closes on ground click) -->
  <aside
    aria-label="Agent Mission Detail Card"
    aria-hidden={!detailCardOpen}
    inert={!detailCardOpen}
    data-testid="fullscreen-detail-card"
    data-open={detailCardOpen ? 'true' : 'false'}
    class="absolute top-[64px] right-4 bottom-14 z-30 w-[min(390px,calc(100vw-2rem))] rounded-[14px] border flex flex-col overflow-hidden shadow-2xl transition-all duration-300 ease-out {detailCardOpen ? 'translate-x-0 scale-100 opacity-100 pointer-events-auto' : 'translate-x-4 scale-[0.97] opacity-0 pointer-events-none'}"
    style="contain: layout paint; background: rgba(11, 17, 30, 0.95); border-color: rgba(56, 189, 248, 0.36); color: #f1f5f9; --color-text: #f1f5f9; --color-text-muted: #cbd5e1; --color-surface: #131c2e; --color-border: #334155; --color-primary: #38bdf8; --color-primary-glow: rgba(56, 189, 248, 0.14); --theme-grad-1: #38bdf8; --am-surface: #131c2e; --am-glass-card-bg: rgba(19, 28, 46, 0.94); --am-line-strong: rgba(148, 163, 184, 0.24); --am-ink: #f1f5f9; --am-ink-2: #cbd5e1; --theme-surface: #131c2e;"
  >
    <div class="px-4 py-2.5 border-b flex items-center justify-between gap-2 shrink-0" style="border-color: rgba(148, 163, 184, 0.2); background: rgba(15, 23, 42, 0.9);">
      <span class="text-[11px] font-mono font-bold uppercase tracking-wider text-sky-300">
        Mission Dossier
      </span>
      <button
        type="button"
        onclick={onGroundClick}
        class="px-2.5 py-1 rounded-[5px] border border-slate-700 bg-slate-900 text-slate-200 text-[11px] font-bold cursor-pointer hover:border-sky-400"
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
