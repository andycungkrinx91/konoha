<script>
  import { onMount } from 'svelte';
  import { api } from '#lib/shared/api/index.js';
  import AgentActivity from './AgentActivity.svelte';
  import SystemTelemetryGrid from '#lib/features/dashboard/SystemTelemetryGrid.svelte';
  import SystemGaugesGrid from '#lib/features/dashboard/SystemGaugesGrid.svelte';
  import KonohaMetricsGrid from '#lib/features/dashboard/KonohaMetricsGrid.svelte';
  import { POLL_MS, pushSample } from '#lib/features/dashboard/dashboardFormatters.js';

  let metrics = $state(null);
  let loading = $state(true);
  let error = $state('');
  let lastUpdated = $state(null);

  let cpuHistory = $state([]);
  let procCpuHistory = $state([]);
  let memHistory = $state([]);

  const rootDisk = $derived(metrics?.system?.disk?.mounts?.[0] ?? null);

  async function loadMetrics() {
    try {
      const data = await api.get('/api/v1/system/metrics');
      metrics = data;
      error = '';
      lastUpdated = new Date();
      cpuHistory = pushSample(cpuHistory, data.system?.cpu?.system_pct ?? 0);
      procCpuHistory = pushSample(procCpuHistory, data.system?.cpu?.process_pct ?? 0);
      memHistory = pushSample(memHistory, data.system?.memory?.used_pct ?? 0);
    } catch (err) {
      error = err.message;
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    loadMetrics();
    const interval = setInterval(loadMetrics, POLL_MS);
    const handleAuthRefreshed = () => { loadMetrics(); };
    if (typeof window !== 'undefined') {
      window.addEventListener('konoha:auth-refreshed', handleAuthRefreshed);
    }
    return () => {
      clearInterval(interval);
      if (typeof window !== 'undefined') {
        window.removeEventListener('konoha:auth-refreshed', handleAuthRefreshed);
      }
    };
  });
</script>

<div class="space-y-6 animate-in fade-in duration-300">
  <div class="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
    <div class="flex items-center gap-3">
      <div class="w-11 h-11 rounded-2xl flex items-center justify-center border shadow-lg text-white" style="background: var(--theme-4gradient); border-color: transparent; box-shadow: 0 4px 14px var(--color-primary-glow);">
        <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M3 3v7h7M21 21v-7h-7M3 10a9 9 0 0115-5.7L21 8M21 14a9 9 0 01-15 5.7L3 16" />
        </svg>
      </div>
      <div>
        <h2 class="text-2xl lg:text-3xl font-black tracking-tight" style="color: var(--color-text);">Mission Control Dashboard</h2>
        <p class="text-sm font-medium" style="color: var(--color-text-muted);">Real-time system &amp; village telemetry — refreshed every {POLL_MS / 1000}s</p>
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-3">
      <a
        href="/activity"
        class="btn-3d px-3.5 py-1.5 rounded-full border text-xs font-extrabold flex items-center gap-2 transition-all cursor-pointer"
        style="background: var(--theme-4gradient); color: #ffffff; border-color: transparent; box-shadow: 0 4px 14px var(--color-primary-glow);"
        data-testid="dashboard-open-spider-link"
      >
        <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
        <span>Open Agent Spider</span>
      </a>
      <div
        class="telemetry-lamp-container flex items-center gap-2 px-3 py-1.5 rounded-full border shadow-sm select-none"
        style="background: color-mix(in srgb, var(--color-primary) 8%, var(--color-surface)); border-color: color-mix(in srgb, var(--color-primary) 28%, var(--color-border));"
        title="Active Telemetry Lamp — Looping Theme Pulse"
      >
        <span class="telemetry-lamp-beacon" aria-hidden="true"></span>
        <span class="text-xs font-mono font-bold tracking-wide" style="color: var(--color-primary);">Pulse Active</span>
      </div>
      {#if lastUpdated}
        <span class="text-xs font-mono px-3 py-1.5 rounded-full border" style="color: var(--color-text-muted); border-color: var(--color-border);">
          Updated {lastUpdated.toLocaleTimeString()}
        </span>
      {/if}
      <span class="flex items-center gap-2 text-xs font-semibold px-3 py-1.5 rounded-full border badge-status badge-status-success">
        <span class="relative flex h-2 w-2">
          <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-status-success opacity-75"></span>
          <span class="relative inline-flex rounded-full h-2 w-2 bg-status-success"></span>
        </span>
        LIVE
      </span>
    </div>
  </div>

  {#if error}
    <div class="glass-card-3d p-5 rounded-2xl border border-status-danger-soft bg-status-danger-soft">
      <p class="text-sm font-semibold text-status-danger">Failed to load metrics: {error}</p>
      <p class="text-xs mt-1" style="color: var(--color-text-muted);">Ensure the Konoha web server is running and reachable.</p>
    </div>
  {/if}

  {#if loading && !metrics}
    <div class="glass-card-3d p-10 rounded-3xl border text-center" style="border-color: var(--color-border);">
      <p class="text-sm font-semibold animate-pulse" style="color: var(--color-text-muted);">Collecting telemetry from the village…</p>
    </div>
  {/if}

  {#if metrics}
    <svg class="sr-only" aria-hidden="true" width="0" height="0">
      <defs>
        <linearGradient id="dashboard-3d-sparkline-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--theme-grad-1)" stop-opacity="0.38" />
          <stop offset="50%" stop-color="var(--theme-grad-2)" stop-opacity="0.18" />
          <stop offset="100%" stop-color="var(--theme-grad-4)" stop-opacity="0.02" />
        </linearGradient>
        <linearGradient id="dashboard-3d-sparkline-proc" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--theme-grad-2)" stop-opacity="0.38" />
          <stop offset="50%" stop-color="var(--theme-grad-3)" stop-opacity="0.18" />
          <stop offset="100%" stop-color="var(--theme-grad-1)" stop-opacity="0.02" />
        </linearGradient>
        <linearGradient id="dashboard-3d-sparkline-mem" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--theme-grad-3)" stop-opacity="0.38" />
          <stop offset="50%" stop-color="var(--theme-grad-4)" stop-opacity="0.18" />
          <stop offset="100%" stop-color="var(--theme-grad-2)" stop-opacity="0.02" />
        </linearGradient>
        <linearGradient id="dashboard-3d-stroke" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="var(--theme-grad-1)" />
          <stop offset="33%" stop-color="var(--theme-grad-2)" />
          <stop offset="66%" stop-color="var(--theme-grad-3)" />
          <stop offset="100%" stop-color="var(--theme-grad-4)" />
        </linearGradient>
        <linearGradient id="dashboard-3d-gauge-grad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="var(--theme-gauge-arc-start)" />
          <stop offset="100%" stop-color="var(--theme-gauge-arc-end)" />
        </linearGradient>
      </defs>
    </svg>

    <SystemTelemetryGrid {metrics} {cpuHistory} {procCpuHistory} {memHistory} {rootDisk} />
    <SystemGaugesGrid {metrics} {rootDisk} />
    <KonohaMetricsGrid features={metrics.features} />

    <section class="glass-card-3d rounded-[5px] border p-5 sm:p-6" style="border-color: var(--color-border);" data-testid="overview-agent-activity-section">
      <AgentActivity embedded={true} />
    </section>
  {/if}
</div>
