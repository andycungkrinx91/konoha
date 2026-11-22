<script>
  import { onMount } from 'svelte';
  import { konohaApi } from '#lib/shared/api/index.js';
  import AgentActivity from './AgentActivity.svelte';
  import SystemTelemetryGrid from '#lib/features/dashboard/SystemTelemetryGrid.svelte';
  import SystemGaugesGrid from '#lib/features/dashboard/SystemGaugesGrid.svelte';
  import KonohaMetricsGrid from '#lib/features/dashboard/KonohaMetricsGrid.svelte';
  import { POLL_MS, pushSample } from '#lib/features/dashboard/dashboardFormatters.js';
  import { NinjaLoader, NinjaSquadBar } from '#lib/shared/ui/index.js';
  import { motionReveal, magneticHover } from '#lib/shared/motion/index.js';

  let metrics = $state(null);
  let loading = $state(true);
  let error = $state('');
  let lastUpdated = $state(null);

  let cpuHistory = $state([]);
  let procCpuHistory = $state([]);
  let memHistory = $state([]);

  const rootDisk = $derived(metrics?.system?.disk?.mounts?.[0] ?? null);
  const dateline = $derived.by(() => {
    const now = lastUpdated || new Date();
    const day = now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase();
    const time = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${day} · ${time} · KONOHA GATEWAY`;
  });

  async function loadMetrics() {
    try {
      const data = await konohaApi.system.metrics();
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
  <!-- Atmosphere Architectural Overview Header -->
  <div
    use:motionReveal={{ y: 12, duration: 360, immediate: true }}
    class="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between pt-1"
  >
    <div class="space-y-1.5 min-w-0">
      <p class="text-[11px] font-mono font-semibold uppercase tracking-[0.08em]" style="color: var(--am-ink-3);">
        {dateline}
      </p>
      <h2 class="font-display text-3xl lg:text-[36px] font-extrabold tracking-tight leading-none" style="color: var(--am-ink);">
        Mission Control Dashboard
      </h2>
      <p class="text-[13.5px] font-medium" style="color: var(--am-ink-2);">
        Real-time system &amp; village telemetry — refreshed every {POLL_MS / 1000}s
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-2.5">
      <div
        class="am-well-pill flex items-center gap-2 px-3.5 py-2 select-none"
        title="Active Telemetry Lamp — Looping Theme Pulse"
      >
        <span class="telemetry-lamp-beacon" aria-hidden="true"></span>
        <span class="text-[11.5px] font-mono font-bold tracking-wide" style="color: var(--theme-focus);">Pulse Active</span>
      </div>

      {#if lastUpdated}
        <span class="am-well-pill text-[11.5px] font-mono px-3.5 py-2" style="color: var(--am-ink-2);">
          Updated {lastUpdated.toLocaleTimeString()}
        </span>
      {/if}

      <span class="flex items-center gap-2 text-[11.5px] font-bold px-3.5 py-2 rounded-full border badge-status badge-status-success">
        <span class="relative flex h-2 w-2">
          <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-status-success opacity-75"></span>
          <span class="relative inline-flex rounded-full h-2 w-2 bg-status-success"></span>
        </span>
        LIVE
      </span>

      <a
        href="/activity"
        use:magneticHover={{ strength: 3, lift: 2 }}
        class="btn-3d btn-3d-primary px-5 py-2.5 text-xs font-extrabold flex items-center gap-2 cursor-pointer"
        data-testid="dashboard-open-spider-link"
      >
        <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
        <span>Open Agent Spider</span>
      </a>
    </div>
  </div>

  <!-- Interactive All-9 Shinobi Anime Stage -->
  <NinjaSquadBar />

  {#if error}
    <div class="glass-card-3d p-5 border border-status-danger-soft bg-status-danger-soft">
      <p class="text-sm font-semibold text-status-danger">Failed to load metrics: {error}</p>
      <p class="text-xs mt-1" style="color: var(--am-ink-2);">Ensure the Konoha web server is running and reachable.</p>
    </div>
  {/if}

  {#if loading && !metrics}
    <NinjaLoader message="Collecting real-time village telemetry…" />
  {/if}

  {#if metrics}
    <svg class="sr-only" aria-hidden="true" width="0" height="0">
      <defs>
        <linearGradient id="dashboard-3d-sparkline-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--theme-grad-1)" stop-opacity="0.34" />
          <stop offset="55%" stop-color="var(--theme-grad-2)" stop-opacity="0.16" />
          <stop offset="100%" stop-color="var(--theme-grad-4)" stop-opacity="0.02" />
        </linearGradient>
        <linearGradient id="dashboard-3d-sparkline-proc" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--theme-grad-2)" stop-opacity="0.34" />
          <stop offset="55%" stop-color="var(--theme-grad-3)" stop-opacity="0.16" />
          <stop offset="100%" stop-color="var(--theme-grad-1)" stop-opacity="0.02" />
        </linearGradient>
        <linearGradient id="dashboard-3d-sparkline-mem" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--theme-grad-3)" stop-opacity="0.34" />
          <stop offset="55%" stop-color="var(--theme-grad-4)" stop-opacity="0.16" />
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

    <div use:motionReveal={{ y: 16, duration: 420, staggerSelector: '.metric-card-3d', staggerMs: 45 }}>
      <SystemTelemetryGrid {metrics} {cpuHistory} {procCpuHistory} {memHistory} {rootDisk} />
    </div>
    <div use:motionReveal={{ y: 16, duration: 440, delay: 50 }}>
      <SystemGaugesGrid {metrics} {rootDisk} />
    </div>
    <div use:motionReveal={{ y: 16, duration: 440, delay: 80 }}>
      <KonohaMetricsGrid features={metrics.features} />
    </div>

    <section
      use:motionReveal={{ y: 18, duration: 460 }}
      class="glass-card-3d p-6"
      data-testid="overview-agent-activity-section"
    >
      <AgentActivity embedded={true} />
    </section>
  {/if}
</div>
