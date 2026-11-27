<script lang="ts">
  import type { ActivityStreamStatus } from './liveActivityStream.ts';
  import type { VillageOperationsSummary } from './islandLayout.ts';
  import type { ClientRenderMode, EffectiveClientProfile } from '#lib/features/studio3d/renderCapabilities.ts';

  export type ActivityViewMode = '3d' | 'spider' | 'table';

  let {
    viewMode = '3d' as ActivityViewMode,
    streamStatus = 'connecting' as ActivityStreamStatus,
    operations,
    renderMode = 'auto' as ClientRenderMode,
    renderProfile = null as EffectiveClientProfile | null,
    isFullScreen = false,
    onChangeViewMode = (() => {}) as (mode: ActivityViewMode) => void,
    onChangeRenderMode = (() => {}) as (mode: ClientRenderMode) => void,
    onToggleFullScreen = (() => {}) as () => void,
    onRefresh = (() => {}) as () => void
  }: {
    viewMode?: ActivityViewMode;
    streamStatus?: ActivityStreamStatus;
    operations: VillageOperationsSummary;
    renderMode?: ClientRenderMode;
    renderProfile?: EffectiveClientProfile | null;
    isFullScreen?: boolean;
    onChangeViewMode?: (mode: ActivityViewMode) => void;
    onChangeRenderMode?: (mode: ClientRenderMode) => void;
    onToggleFullScreen?: () => void;
    onRefresh?: () => void;
  } = $props();

  const streamLabel = $derived(
    streamStatus === 'connected'
      ? 'Stream Synced'
      : streamStatus === 'reconnecting'
        ? 'Reconnecting'
        : streamStatus === 'offline'
          ? 'Offline'
          : 'Syncing'
  );

  const streamToneClass = $derived(
    streamStatus === 'connected'
      ? 'text-emerald-300 border-emerald-500/40 bg-emerald-950/50'
      : streamStatus === 'reconnecting'
        ? 'text-amber-300 border-amber-500/40 bg-amber-950/50'
        : 'text-slate-300 border-slate-600/50 bg-slate-900/70'
  );

  const engineBadge = $derived(
    renderProfile?.effectiveComputeMode === 'gpu'
      ? 'GPU'
      : renderProfile?.effectiveComputeMode === 'igpu'
        ? 'iGPU'
        : 'CPU 2D'
  );
</script>

<header
  class="pointer-events-auto flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-[10px] border text-slate-100"
  style="background: rgba(7, 11, 22, 0.86); border-color: rgba(148, 163, 184, 0.24); backdrop-filter: blur(12px);"
  data-testid="activity-top-bar"
>
  <div class="flex flex-wrap items-center gap-2.5">
    <h2 class="text-xs sm:text-[13px] font-black tracking-tight text-slate-50 whitespace-nowrap">
      Konoha Village
    </h2>

    <span
      class="px-2 py-0.5 rounded-[5px] border text-[10.5px] font-mono font-bold {streamToneClass}"
      data-testid="activity-top-stream-state"
      data-stream-status={streamStatus}
    >
      {streamLabel}
    </span>

    <span
      class="px-2 py-0.5 rounded-[5px] border border-sky-500/35 bg-sky-950/45 text-[10.5px] font-mono font-bold text-sky-200 tabular-nums"
      data-testid="activity-top-active-count"
    >
      Active {operations.working}/{operations.total_agents}
    </span>
  </div>

  <div class="flex flex-wrap items-center gap-1.5">
    <div
      class="inline-flex items-center rounded-[6px] border border-slate-700/80 bg-slate-950/80 p-0.5"
      role="tablist"
      aria-label="Village view mode"
    >
      {#each [
        { id: '3d' as ActivityViewMode, label: '3D Village', testId: 'view-mode-3d' },
        { id: 'spider' as ActivityViewMode, label: '2D Village', testId: 'view-mode-spider' },
        { id: 'table' as ActivityViewMode, label: 'Table', testId: 'view-mode-table' }
      ] as tab (tab.id)}
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === tab.id}
          onclick={() => onChangeViewMode(tab.id)}
          data-testid={tab.testId}
          class="px-2.5 py-1 rounded-[4px] text-[11px] font-bold transition-colors cursor-pointer {viewMode === tab.id ? 'text-white' : 'text-slate-300 hover:text-white'}"
          style={viewMode === tab.id ? 'background: var(--theme-4gradient);' : 'background: transparent;'}
        >
          {tab.label}
        </button>
      {/each}
    </div>

    {#if viewMode === '3d'}
      <select
        aria-label="3D render profile"
        data-testid="activity-3d-render-mode"
        value={renderMode}
        onchange={(e) => onChangeRenderMode((e.currentTarget as HTMLSelectElement).value as ClientRenderMode)}
        class="px-2 py-1 rounded-[5px] border border-slate-700 bg-slate-900/90 text-[10.5px] font-mono font-bold text-slate-200 cursor-pointer"
        title={renderProfile?.reason || 'Adaptive render tier'}
      >
        <option value="auto">Auto ({engineBadge})</option>
        <option value="gpu">GPU</option>
        <option value="igpu">iGPU</option>
        <option value="cpu">CPU 2D</option>
      </select>
    {/if}

    <button
      type="button"
      onclick={onRefresh}
      class="px-2.5 py-1 rounded-[5px] border border-slate-700 bg-slate-900/90 text-[11px] font-bold text-slate-200 hover:border-slate-500 cursor-pointer"
      data-testid="activity-top-sync-btn"
    >
      Sync
    </button>

    <button
      type="button"
      onclick={onToggleFullScreen}
      class="px-2.5 py-1 rounded-[5px] border border-transparent text-[11px] font-extrabold text-white cursor-pointer"
      style="background: var(--theme-4gradient);"
      data-testid={isFullScreen && viewMode === '3d' ? 'activity-fullscreen-close' : 'activity-fullscreen-btn'}
      aria-label={isFullScreen ? 'Exit Full Screen Village' : 'Open Full Screen Village'}
    >
      {isFullScreen ? 'Exit' : 'Full Screen'}
    </button>
  </div>
</header>
