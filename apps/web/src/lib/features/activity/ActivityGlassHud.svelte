<script lang="ts">
  import type { VillageOperationsSummary } from './islandLayout.ts';
  import type { BrowserPerfMetrics, ServerPerfMetrics } from './activityTelemetryStore.svelte.ts';

  let {
    operations,
    browserMetrics,
    serverMetrics,
    engineLabel = 'Auto'
  }: {
    operations: VillageOperationsSummary;
    browserMetrics: BrowserPerfMetrics;
    serverMetrics: ServerPerfMetrics;
    engineLabel?: string;
  } = $props();

  let collapsed = $state(false);

  function fmtNum(val: number | null, suffix = '', digits = 1): string {
    if (val === null || !Number.isFinite(val)) return '-';
    const text = digits === 0 ? Math.round(val).toString() : val.toFixed(digits);
    return suffix ? `${text}${suffix}` : text;
  }

  const load3dText = $derived.by(() => {
    if (browserMetrics.drawCalls === null && browserMetrics.triangles === null) return '-';
    const calls = browserMetrics.drawCalls ?? 0;
    const tris = browserMetrics.triangles ?? 0;
    const triText = tris >= 1000 ? `${(tris / 1000).toFixed(1)}k` : `${tris}`;
    return `${calls} dc · ${triText} tri`;
  });

  const serverMemText = $derived.by(() => {
    if (serverMetrics.rssMb !== null) return `${serverMetrics.rssMb.toFixed(0)} MB`;
    if (serverMetrics.heapMb !== null) return `${serverMetrics.heapMb.toFixed(0)} MB`;
    return '-';
  });
</script>

<aside
  class="pointer-events-auto w-[238px] sm:w-[254px] rounded-[12px] border shadow-2xl overflow-hidden"
  style="background: var(--am-glass-card-bg, var(--color-surface)); border-color: var(--color-border); color: var(--color-text);"
  aria-label="Village Operations and Performance HUD"
  data-testid="activity-glass-hud"
>
  <div class="px-3.5 py-2 border-b flex items-center justify-between gap-2" style="border-color: var(--color-border);">
    <span class="text-[10.5px] font-black uppercase tracking-[0.14em]" style="color: var(--theme-focus);">
      Operations
    </span>
    <button
      type="button"
      onclick={() => { collapsed = !collapsed; }}
      class="text-[10px] font-bold cursor-pointer"
      style="color: var(--color-text-muted);"
      data-testid="hud-toggle-collapse"
    >
      {collapsed ? 'Expand' : 'Hide'}
    </button>
  </div>

  {#if !collapsed}
    <div class="p-3.5 space-y-3.5 text-[11px]">
      <!-- Operations Status Breakdown -->
      <div class="space-y-1.5" data-testid="hud-operations-section">
        <div class="flex items-center justify-between">
          <span class="font-medium" style="color: var(--color-text-muted);">Working</span>
          <span class="font-mono font-extrabold tabular-nums" style="color: var(--theme-success);" data-testid="hud-ops-working">
            {operations.working}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="font-medium" style="color: var(--color-text-muted);">Waiting for you</span>
          <span class="font-mono font-extrabold tabular-nums" style="color: var(--theme-warning);" data-testid="hud-ops-waiting">
            {operations.waiting_for_user}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="font-medium" style="color: var(--color-text-muted);">Needs a look</span>
          <span class="font-mono font-extrabold tabular-nums" style="color: var(--theme-danger);" data-testid="hud-ops-needs-look">
            {operations.needs_look}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="font-medium" style="color: var(--color-text-muted);">Standby</span>
          <span class="font-mono font-extrabold tabular-nums" style="color: var(--theme-focus);" data-testid="hud-ops-standby">
            {operations.standby}
          </span>
        </div>
        <div class="pt-1.5 mt-1 border-t flex items-center justify-between" style="border-color: var(--color-border);">
          <span class="font-bold" style="color: var(--color-text);">Team load</span>
          <span class="font-mono font-black tabular-nums" style="color: var(--color-text);" data-testid="hud-ops-team-load">
            {operations.team_load}/{operations.total_agents}
          </span>
        </div>
      </div>

      <!-- Browser 3D Performance Telemetry -->
      <div class="pt-3 border-t space-y-1.5" style="border-color: var(--color-border);" data-testid="hud-performance-section">
        <div class="flex items-center justify-between mb-1">
          <span class="text-[10.5px] font-black uppercase tracking-[0.14em]" style="color: var(--theme-link);">
            Performance
          </span>
          <span class="text-[9.5px] font-mono truncate max-w-[115px]" style="color: var(--color-text-muted);" title={engineLabel}>
            {engineLabel}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span style="color: var(--color-text-muted);">Frame rate</span>
          <span class="font-mono font-bold tabular-nums" style="color: var(--color-text);" data-testid="hud-perf-fps">
            {fmtNum(browserMetrics.fps, ' fps', 0)}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span style="color: var(--color-text-muted);">Render per frame</span>
          <span class="font-mono font-bold tabular-nums" style="color: var(--color-text);" data-testid="hud-perf-frame-ms">
            {fmtNum(browserMetrics.frameMs, ' ms', 1)}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span style="color: var(--color-text-muted);">Stutters (10s)</span>
          <span class="font-mono font-bold tabular-nums" style="color: {browserMetrics.stutters10s > 0 ? 'var(--theme-warning)' : 'var(--theme-success)'};" data-testid="hud-perf-stutters">
            {browserMetrics.stutters10s}
          </span>
        </div>
        <div class="flex items-center justify-between gap-2">
          <span class="shrink-0" style="color: var(--color-text-muted);">3D load</span>
          <span class="font-mono font-bold tabular-nums truncate" style="color: var(--theme-focus);" data-testid="hud-perf-3d-load">
            {load3dText}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span style="color: var(--color-text-muted);">Browser memory</span>
          <span class="font-mono font-bold tabular-nums" style="color: var(--color-text);" data-testid="hud-perf-browser-mem">
            {fmtNum(browserMetrics.memoryMb, ' MB', 1)}
          </span>
        </div>
      </div>

      <!-- Office Server Live Metrics -->
      <div class="pt-3 border-t space-y-1.5" style="border-color: var(--color-border);" data-testid="hud-server-section">
        <div class="text-[10px] font-black uppercase tracking-[0.14em] mb-1" style="color: var(--theme-success);">
          Office server
        </div>
        <div class="flex items-center justify-between">
          <span style="color: var(--color-text-muted);">Server CPU</span>
          <span class="font-mono font-bold tabular-nums" style="color: var(--color-text);" data-testid="hud-server-cpu">
            {fmtNum(serverMetrics.cpuPct, '%', 1)}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span style="color: var(--color-text-muted);">Server delay</span>
          <span class="font-mono font-bold tabular-nums" style="color: var(--color-text);" data-testid="hud-server-delay">
            {fmtNum(serverMetrics.delayMs, ' ms', 1)}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span style="color: var(--color-text-muted);">Server memory</span>
          <span class="font-mono font-bold tabular-nums" style="color: var(--color-text);" data-testid="hud-server-mem">
            {serverMemText}
          </span>
        </div>
      </div>
    </div>
  {/if}
</aside>
