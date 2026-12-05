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

  const streamStyle = $derived(
    streamStatus === 'connected'
      ? 'color: var(--theme-success); border-color: color-mix(in srgb, var(--theme-success) 42%, var(--color-border)); background: color-mix(in srgb, var(--theme-success) 12%, var(--am-surface, var(--color-surface)));'
      : streamStatus === 'reconnecting'
        ? 'color: var(--theme-warning); border-color: color-mix(in srgb, var(--theme-warning) 42%, var(--color-border)); background: color-mix(in srgb, var(--theme-warning) 12%, var(--am-surface, var(--color-surface)));'
        : 'color: var(--color-text-muted); border-color: var(--color-border); background: var(--am-well-bg, var(--color-surface));'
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
  class="pointer-events-auto flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-[10px] border shadow-lg"
  style="background: var(--am-glass-card-bg, var(--color-surface)); border-color: var(--color-border); color: var(--color-text);"
  data-testid="activity-top-bar"
>
  <div class="flex flex-wrap items-center gap-2.5">
    <h2 class="text-xs sm:text-[13px] font-black tracking-tight whitespace-nowrap" style="color: var(--color-text);">
      Konoha Village
    </h2>

    <span
      class="px-2 py-0.5 rounded-[5px] border text-[10.5px] font-mono font-bold"
      style={streamStyle}
      data-testid="activity-top-stream-state"
      data-stream-status={streamStatus}
    >
      {streamLabel}
    </span>

    <span
      class="px-2 py-0.5 rounded-[5px] border text-[10.5px] font-mono font-bold tabular-nums"
      style="border-color: color-mix(in srgb, var(--theme-focus) 38%, var(--color-border)); background: color-mix(in srgb, var(--theme-focus) 12%, var(--am-surface, var(--color-surface))); color: var(--theme-focus);"
      data-testid="activity-top-active-count"
    >
      Active {operations.working}/{operations.total_agents}
    </span>
  </div>

  <div class="flex flex-wrap items-center gap-1.5">
    <div
      class="inline-flex items-center rounded-[6px] border p-0.5"
      style="border-color: var(--color-border); background: var(--am-well-bg, var(--color-bg));"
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
          class="px-2.5 py-1 rounded-[4px] text-[11px] font-bold transition-colors cursor-pointer"
          style={viewMode === tab.id ? 'background: var(--theme-4gradient); color: #ffffff;' : 'background: transparent; color: var(--color-text-muted);'}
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
        class="px-2 py-1 rounded-[5px] border text-[10.5px] font-mono font-bold cursor-pointer"
        style="border-color: var(--color-border); background: var(--am-well-bg, var(--color-surface)); color: var(--color-text);"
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
      class="px-2.5 py-1 rounded-[5px] border text-[11px] font-bold cursor-pointer"
      style="border-color: var(--color-border); background: var(--am-well-bg, var(--color-surface)); color: var(--color-text);"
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
