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
    if (val === null || !Number.isFinite(val)) return '—';
    const text = digits === 0 ? Math.round(val).toString() : val.toFixed(digits);
    return suffix ? `${text}${suffix}` : text;
  }

  const load3dText = $derived.by(() => {
    if (browserMetrics.drawCalls === null && browserMetrics.triangles === null) return '—';
    const calls = browserMetrics.drawCalls ?? 0;
    const tris = browserMetrics.triangles ?? 0;
    const triText = tris >= 1000 ? `${(tris / 1000).toFixed(1)}k` : `${tris}`;
    return `${calls} dc · ${triText} tri`;
  });

  const serverMemText = $derived.by(() => {
    if (serverMetrics.rssMb !== null) return `${serverMetrics.rssMb.toFixed(0)} MB`;
    if (serverMetrics.heapMb !== null) return `${serverMetrics.heapMb.toFixed(0)} MB`;
    return '—';
  });
</script>

<aside
  class="pointer-events-auto w-[238px] sm:w-[254px] rounded-[12px] border text-slate-100 shadow-2xl overflow-hidden"
  style="background: rgba(7, 11, 22, 0.84); border-color: rgba(148, 163, 184, 0.24); backdrop-filter: blur(12px);"
  aria-label="Village Operations and Performance HUD"
  data-testid="activity-glass-hud"
>
  <div class="px-3.5 py-2 border-b border-slate-800/80 flex items-center justify-between gap-2">
    <span class="text-[10.5px] font-black uppercase tracking-[0.14em] text-sky-300">
      Operations
    </span>
    <button
      type="button"
      onclick={() => { collapsed = !collapsed; }}
      class="text-[10px] font-bold text-slate-400 hover:text-slate-100 cursor-pointer"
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
          <span class="text-slate-300 font-medium">Working</span>
          <span class="font-mono font-extrabold text-emerald-300 tabular-nums" data-testid="hud-ops-working">
            {operations.working}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-slate-300 font-medium">Waiting for you</span>
          <span class="font-mono font-extrabold text-amber-300 tabular-nums" data-testid="hud-ops-waiting">
            {operations.waiting_for_user}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-slate-300 font-medium">Needs a look</span>
          <span class="font-mono font-extrabold text-rose-300 tabular-nums" data-testid="hud-ops-needs-look">
            {operations.needs_look}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-slate-300 font-medium">Standby</span>
          <span class="font-mono font-extrabold text-sky-300 tabular-nums" data-testid="hud-ops-standby">
            {operations.standby}
          </span>
        </div>
        <div class="pt-1.5 mt-1 border-t border-slate-800/80 flex items-center justify-between">
          <span class="text-slate-200 font-bold">Team load</span>
          <span class="font-mono font-black text-slate-50 tabular-nums" data-testid="hud-ops-team-load">
            {operations.team_load}/{operations.total_agents}
          </span>
        </div>
      </div>

      <!-- Browser 3D Performance Telemetry -->
      <div class="pt-3 border-t border-slate-800/80 space-y-1.5" data-testid="hud-performance-section">
        <div class="flex items-center justify-between mb-1">
          <span class="text-[10.5px] font-black uppercase tracking-[0.14em] text-violet-300">
            Performance
          </span>
          <span class="text-[9.5px] font-mono text-slate-400 truncate max-w-[115px]" title={engineLabel}>
            {engineLabel}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-slate-400">Frame rate</span>
          <span class="font-mono font-bold text-slate-100 tabular-nums" data-testid="hud-perf-fps">
            {fmtNum(browserMetrics.fps, ' fps', 0)}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-slate-400">Render per frame</span>
          <span class="font-mono font-bold text-slate-100 tabular-nums" data-testid="hud-perf-frame-ms">
            {fmtNum(browserMetrics.frameMs, ' ms', 1)}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-slate-400">Stutters (10s)</span>
          <span class="font-mono font-bold tabular-nums {browserMetrics.stutters10s > 0 ? 'text-amber-300' : 'text-emerald-300'}" data-testid="hud-perf-stutters">
            {browserMetrics.stutters10s}
          </span>
        </div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-slate-400 shrink-0">3D load</span>
          <span class="font-mono font-bold text-sky-200 tabular-nums truncate" data-testid="hud-perf-3d-load">
            {load3dText}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-slate-400">Browser memory</span>
          <span class="font-mono font-bold text-slate-200 tabular-nums" data-testid="hud-perf-browser-mem">
            {fmtNum(browserMetrics.memoryMb, ' MB', 1)}
          </span>
        </div>
      </div>

      <!-- Office Server Live Metrics -->
      <div class="pt-3 border-t border-slate-800/80 space-y-1.5" data-testid="hud-server-section">
        <div class="text-[10px] font-black uppercase tracking-[0.14em] text-emerald-300 mb-1">
          Office server
        </div>
        <div class="flex items-center justify-between">
          <span class="text-slate-400">Server CPU</span>
          <span class="font-mono font-bold text-slate-100 tabular-nums" data-testid="hud-server-cpu">
            {fmtNum(serverMetrics.cpuPct, '%', 1)}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-slate-400">Server delay</span>
          <span class="font-mono font-bold text-slate-100 tabular-nums" data-testid="hud-server-delay">
            {fmtNum(serverMetrics.delayMs, ' ms', 1)}
          </span>
        </div>
        <div class="flex items-center justify-between">
          <span class="text-slate-400">Server memory</span>
          <span class="font-mono font-bold text-slate-100 tabular-nums" data-testid="hud-server-mem">
            {serverMemText}
          </span>
        </div>
      </div>
    </div>
  {/if}
</aside>
