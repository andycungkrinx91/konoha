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
  <!-- 4-Color Gradient Mission Control Header -->
  <div
    use:motionReveal={{ y: 12, duration: 360, immediate: true }}
    class="glass-card-3d rounded-[5px] border p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 relative overflow-hidden"
    style="border-color: color-mix(in srgb, var(--theme-grad-2) 38%, var(--color-border));"
  >
    <div class="pointer-events-none absolute top-0 left-0 right-0 h-1 animate-gradient-flow" style="background: var(--theme-4gradient-bar);" aria-hidden="true"></div>

    <div class="relative z-10 flex items-center gap-3.5">
      <div class="w-11 h-11 rounded-[5px] flex items-center justify-center border shadow-lg text-white shrink-0" style="background: var(--theme-4gradient); border-color: transparent; box-shadow: 0 4px 16px var(--color-primary-glow);">
        <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M3 3v7h7M21 21v-7h-7M3 10a9 9 0 0115-5.7L21 8M21 14a9 9 0 01-15 5.7L3 16" />
        </svg>
      </div>
      <div>
        <h2 class="text-2xl lg:text-3xl font-black tracking-tight" style="color: var(--color-text);">Mission Control Dashboard</h2>
        <p class="text-sm font-medium" style="color: var(--color-text-muted);">Real-time system &amp; village telemetry — refreshed every {POLL_MS / 1000}s</p>
      </div>
    </div>

    <div class="relative z-10 flex flex-wrap items-center gap-2.5">
      <a
        href="/activity"
        use:magneticHover={{ strength: 3, lift: 2 }}
        class="btn-3d btn-3d-primary px-4 py-1.5 rounded-[5px] border text-xs font-extrabold flex items-center gap-2 transition-all cursor-pointer"
        data-testid="dashboard-open-spider-link"
      >
        <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
        <span>Open Agent Spider</span>
      </a>
      <div
        class="telemetry-lamp-container flex items-center gap-2 px-3 py-1.5 rounded-[5px] border shadow-sm select-none"
        style="background: var(--theme-4gradient-subtle); border-color: color-mix(in srgb, var(--theme-grad-2) 40%, var(--color-border));"
        title="Active Telemetry Lamp — Looping Theme Pulse"
      >
        <span class="telemetry-lamp-beacon" aria-hidden="true"></span>
        <span class="text-xs font-mono font-bold tracking-wide" style="color: var(--theme-focus);">Pulse Active</span>
      </div>
      {#if lastUpdated}
        <span class="text-xs font-mono px-3 py-1.5 rounded-[5px] border" style="color: var(--color-text-muted); border-color: color-mix(in srgb, var(--theme-grad-3) 34%, var(--color-border));">
          Updated {lastUpdated.toLocaleTimeString()}
        </span>
      {/if}
      <span class="flex items-center gap-2 text-xs font-semibold px-3 py-1.5 rounded-[5px] border badge-status badge-status-success">
        <span class="relative flex h-2 w-2">
          <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-status-success opacity-75"></span>
          <span class="relative inline-flex rounded-full h-2 w-2 bg-status-success"></span>
        </span>
        LIVE
      </span>
    </div>
  </div>

  <!-- Interactive All-9 Shinobi Anime Stage -->
  <NinjaSquadBar />

  {#if error}
    <div class="glass-card-3d p-5 rounded-[5px] border border-status-danger-soft bg-status-danger-soft">
      <p class="text-sm font-semibold text-status-danger">Failed to load metrics: {error}</p>
      <p class="text-xs mt-1" style="color: var(--color-text-muted);">Ensure the Konoha web server is running and reachable.</p>
    </div>
  {/if}

  {#if loading && !metrics}
    <NinjaLoader message="Collecting real-time village telemetry…" />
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

    <div use:motionReveal={{ y: 18, duration: 420, staggerSelector: '.metric-card-3d', staggerMs: 45 }}>
      <SystemTelemetryGrid {metrics} {cpuHistory} {procCpuHistory} {memHistory} {rootDisk} />
    </div>
    <div use:motionReveal={{ y: 18, duration: 440, delay: 60 }}>
      <SystemGaugesGrid {metrics} {rootDisk} />
    </div>
    <div use:motionReveal={{ y: 18, duration: 440, delay: 90 }}>
      <KonohaMetricsGrid features={metrics.features} />
    </div>

    <section
      use:motionReveal={{ y: 20, duration: 460 }}
      class="glass-card-3d rounded-[5px] border p-5 sm:p-6"
      style="border-color: color-mix(in srgb, var(--theme-grad-2) 34%, var(--color-border));"
      data-testid="overview-agent-activity-section"
    >
      <AgentActivity embedded={true} />
    </section>
  {/if}
</div>
