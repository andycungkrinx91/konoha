<script lang="ts">
  import { onMount } from 'svelte';
  import { konohaApi } from '#lib/shared/api/index.ts';
  import AgentActivity from './AgentActivity.svelte';
  import SystemTelemetryGrid from '#lib/features/dashboard/SystemTelemetryGrid.svelte';
  import SystemGaugesGrid from '#lib/features/dashboard/SystemGaugesGrid.svelte';
  import KonohaMetricsGrid from '#lib/features/dashboard/KonohaMetricsGrid.svelte';
  import { POLL_MS, pushSample, sparklineArea, sparklinePath } from '#lib/features/dashboard/dashboardFormatters.ts';
  import { NinjaLoader, NinjaSquadBar } from '#lib/shared/ui/index.ts';
  import { motionReveal, magneticHover } from '#lib/shared/motion/index.ts';

  let metrics = $state(null);
  let loading = $state(true);
  let error = $state('');
  let lastUpdated = $state(null);

  let cpuHistory = $state([]);
  let procCpuHistory = $state([]);
  let memHistory = $state([]);
  let activeLens = $state('all');

  const LENSES = [
    { id: 'all', label: 'All Telemetry' },
    { id: 'hardware', label: 'Hardware' },
    { id: 'squad', label: 'Shinobi Squad' }
  ];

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
    class="space-y-4 pt-0.5"
  >
    <div class="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div class="space-y-1 min-w-0">
        <p class="text-[11px] font-mono font-semibold uppercase tracking-[0.08em]" style="color: var(--am-ink-3);">
          {dateline}
        </p>
        <h2 class="font-display text-3xl lg:text-[38px] font-extrabold tracking-tight leading-none" style="color: var(--am-ink);">
          Mission Control Dashboard
        </h2>
        <p class="text-[13.5px] font-medium" style="color: var(--am-ink-2);">
          Real-time system &amp; village telemetry — refreshed every {POLL_MS / 1000}s
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2.5">
        <a
          href="/activity"
          use:magneticHover={{ strength: 3, lift: 2 }}
          class="btn-3d btn-3d-primary px-5 py-2.5 text-xs font-extrabold flex items-center gap-2 cursor-pointer"
          data-testid="dashboard-open-spider-link"
        >
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
          </svg>
          <span>Open Konoha Village</span>
        </a>
      </div>
    </div>

    <!-- Atmosphere Carved Segmented Lens Bar + Recessed Telemetry Strip -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="am-well p-1 inline-flex items-center gap-1 rounded-full" role="tablist" aria-label="Dashboard lens switcher">
        {#each LENSES as lens}
          {@const selected = activeLens === lens.id}
          <button
            type="button"
            role="tab"
            aria-selected={selected}
            onclick={() => { activeLens = lens.id; }}
            class="px-4 py-1.5 rounded-full text-xs font-semibold transition-all duration-150 cursor-pointer"
            style="
              background: {selected ? 'linear-gradient(180deg, var(--am-key-top) 0%, var(--am-key-bottom) 100%)' : 'transparent'};
              color: {selected ? 'var(--am-ink)' : 'var(--am-ink-2)'};
              box-shadow: {selected ? 'var(--am-key-shadow-sm)' : 'none'};
              border: 1px solid {selected ? 'var(--am-line-strong)' : 'transparent'};
            "
          >
            {lens.label}
          </button>
        {/each}
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <div
          class="am-well-pill flex items-center gap-2 px-3.5 py-1.5 select-none"
          title="Active Telemetry Lamp — Looping Theme Pulse"
        >
          <span class="telemetry-lamp-beacon" aria-hidden="true"></span>
          <span class="text-[11.5px] font-mono font-bold tracking-wide" style="color: var(--theme-focus);">Pulse Active</span>
        </div>

        {#if lastUpdated}
          <span class="am-well-pill text-[11.5px] font-mono px-3.5 py-1.5" style="color: var(--am-ink-2);">
            Updated {lastUpdated.toLocaleTimeString()}
          </span>
        {/if}

        <span class="flex items-center gap-2 text-[11.5px] font-bold px-3.5 py-1.5 rounded-full border badge-status badge-status-success">
          <span class="relative flex h-2 w-2">
            <span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-status-success opacity-75"></span>
            <span class="relative inline-flex rounded-full h-2 w-2 bg-status-success"></span>
          </span>
          LIVE
        </span>
      </div>
    </div>
  </div>

  <!-- Interactive All-9 Shinobi Anime Stage (when Squad lens or below KPI row) -->
  {#if activeLens === 'squad'}
    <NinjaSquadBar />
  {/if}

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

    {#if activeLens === 'all' || activeLens === 'hardware'}
      <div use:motionReveal={{ y: 16, duration: 420, staggerSelector: '.metric-card-3d', staggerMs: 45 }}>
        <SystemTelemetryGrid {metrics} {cpuHistory} {procCpuHistory} {memHistory} {rootDisk} />
      </div>
    {/if}

    {#if activeLens === 'all'}
      <!-- Atmosphere Signature Asymmetric 2fr : 1fr Stage (Live Telemetry Area Chart + Sculpted Shinobi Squad Showcase) -->
      <div class="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        <div class="xl:col-span-8 flex flex-col">
          <NinjaSquadBar />
        </div>
        <div class="xl:col-span-4 glass-card-3d p-6 flex flex-col justify-between gap-4">
          <div class="flex items-center justify-between gap-2">
            <div>
              <h3 class="font-display text-[17px] font-bold" style="color: var(--am-ink);">Live Telemetry Wave</h3>
              <p class="text-[11.5px]" style="color: var(--am-ink-3);">CPU, Process &amp; Memory pulse</p>
            </div>
            <span class="am-well-pill px-2.5 py-1 text-[10.5px] font-mono font-semibold" style="color: var(--theme-focus);">
              {POLL_MS / 1000}s tick
            </span>
          </div>

          <div class="am-well p-3.5 flex-1 flex flex-col justify-end min-h-[140px]">
            <svg viewBox="0 0 100 36" preserveAspectRatio="none" class="w-full h-28">
              <line x1="0" y1="9" x2="100" y2="9" stroke="var(--am-line)" stroke-width="0.4" />
              <line x1="0" y1="18" x2="100" y2="18" stroke="var(--am-line)" stroke-width="0.4" />
              <line x1="0" y1="27" x2="100" y2="27" stroke="var(--am-line)" stroke-width="0.4" />
              <path d={sparklineArea(memHistory)} fill="url(#dashboard-3d-sparkline-mem)" />
              <path d={sparklineArea(cpuHistory)} fill="url(#dashboard-3d-sparkline-area)" />
              <path d={sparklinePath(memHistory)} fill="none" stroke="var(--theme-grad-4)" stroke-width="1.6" vector-effect="non-scaling-stroke" />
              <path d={sparklinePath(cpuHistory)} fill="none" stroke="url(#dashboard-3d-stroke)" stroke-width="2.2" vector-effect="non-scaling-stroke" class="sparkline-3d-stroke" />
            </svg>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
            <span class="am-well-pill inline-flex items-center gap-1.5 px-2.5 py-1" style="color: var(--am-ink-2);">
              <span class="w-2 h-2 rounded-full" style="background: var(--theme-grad-1);"></span>
              CPU {metrics.system.cpu.system_pct ?? 0}%
            </span>
            <span class="am-well-pill inline-flex items-center gap-1.5 px-2.5 py-1" style="color: var(--am-ink-2);">
              <span class="w-2 h-2 rounded-full" style="background: var(--theme-grad-4);"></span>
              RAM {metrics.system.memory.used_pct}%
            </span>
            <span class="am-well-pill inline-flex items-center gap-1.5 px-2.5 py-1" style="color: var(--am-ink-2);">
              <span class="w-2 h-2 rounded-full" style="background: var(--theme-grad-2);"></span>
              Proc {metrics.system.cpu.process_pct ?? 0}%
            </span>
          </div>
        </div>
      </div>
    {/if}

    {#if activeLens === 'all' || activeLens === 'hardware'}
      <div use:motionReveal={{ y: 16, duration: 440, delay: 50 }}>
        <SystemGaugesGrid {metrics} {rootDisk} />
      </div>
      <div use:motionReveal={{ y: 16, duration: 440, delay: 80 }}>
        <KonohaMetricsGrid features={metrics.features} />
      </div>
    {/if}

    {#if activeLens === 'all' || activeLens === 'squad'}
      <section
        use:motionReveal={{ y: 18, duration: 460 }}
        class="glass-card-3d p-6"
        data-testid="overview-agent-activity-section"
      >
        <AgentActivity embedded={true} />
      </section>
    {/if}
  {/if}
</div>
