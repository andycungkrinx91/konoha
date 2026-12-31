<script lang="ts">
  import { onMount } from 'svelte';
  import { getErrorMessage } from '#lib/api.ts';
  import { konohaApi } from '#lib/shared/api/index.ts';
  import type { SystemMetricsResponse, VersionStatusSnapshot } from '#lib/shared/api/contracts.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import AgentActivity from './AgentActivity.svelte';
  import SystemTelemetryGrid from '#lib/features/dashboard/SystemTelemetryGrid.svelte';
  import SystemGaugesGrid from '#lib/features/dashboard/SystemGaugesGrid.svelte';
  import KonohaMetricsGrid from '#lib/features/dashboard/KonohaMetricsGrid.svelte';
  import CveOverviewCard from '#lib/features/dashboard/CveOverviewCard.svelte';
  import { POLL_MS, pushSample, sparklineArea, sparklinePath } from '#lib/features/dashboard/dashboardFormatters.ts';
  import { NinjaLoader, NinjaSquadBar } from '#lib/shared/ui/index.ts';
  import { motionReveal, magneticHover } from '#lib/shared/motion/index.ts';

  let metrics = $state<SystemMetricsResponse | null>(null);
  let loading = $state(true);
  let error = $state('');
  let lastUpdated = $state<Date | null>(null);

  let cpuHistory = $state<number[]>([]);
  let procCpuHistory = $state<number[]>([]);
  let memHistory = $state<number[]>([]);
  let activeLens = $state('all');
  let dismissedVersion = $state<string | null>(null);
  let manualCheckingVersion = $state(false);
  let manualVersionStatus = $state<VersionStatusSnapshot | null>(null);

  function formatVersion(version: string): string {
    return String(version).replace(/^v+/i, '');
  }

  const versionStatus = $derived.by<VersionStatusSnapshot | null>(() => {
    const polled = metrics?.version_status ?? null;
    if (!manualVersionStatus) return polled;
    if (!polled) return manualVersionStatus;
    if (polled.latest_version && !manualVersionStatus.latest_version) return polled;
    if (polled.checked_at && manualVersionStatus.checked_at && polled.checked_at > manualVersionStatus.checked_at) {
      return polled;
    }
    if (polled.latest_version && manualVersionStatus.latest_version && polled.latest_version !== manualVersionStatus.latest_version) {
      return polled;
    }
    return manualVersionStatus;
  });

  async function checkVersionNow() {
    if (manualCheckingVersion) return;
    manualCheckingVersion = true;
    try {
      const latest = await konohaApi.system.version(true);
      manualVersionStatus = latest;
      if (latest.update_available && latest.latest_version) {
        if (dismissedVersion === latest.latest_version) {
          dismissedVersion = null;
        }
      } else {
        toast.info(`Konoha v${formatVersion(latest.current_version)} is up to date.`);
      }
    } catch (err: unknown) {
      toast.error(`Version check failed: ${getErrorMessage(err)}`);
    } finally {
      manualCheckingVersion = false;
    }
  }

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
    } catch (err: unknown) {
      error = getErrorMessage(err);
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
          Real-time system &amp; village telemetry, refreshed every {POLL_MS / 1000}s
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

      {#if lastUpdated || versionStatus?.current_version}
        <div class="flex flex-wrap items-center gap-2">
          {#if lastUpdated}
            <span class="am-well-pill text-[11.5px] font-mono px-3.5 py-1.5" style="color: var(--am-ink-2);">
              Updated {lastUpdated.toLocaleTimeString()}
            </span>
          {/if}
          {#if versionStatus?.current_version}
            <span
              data-testid="dashboard-version-badge"
              class="am-well-pill text-[11.5px] font-mono font-semibold px-3 py-1.5"
              style="color: var(--am-ink-2);"
            >
              v{formatVersion(versionStatus.current_version)}
            </span>
          {/if}
        </div>
      {/if}
    </div>
  </div>

  {#if versionStatus?.update_available && versionStatus.latest_version && dismissedVersion !== versionStatus.latest_version}
    {@const rawLatestVersion = versionStatus.latest_version}
    {@const latestVer = formatVersion(rawLatestVersion)}
    {@const currentVer = formatVersion(versionStatus.current_version)}
    {@const upgradeCmd = versionStatus.upgrade_command || 'konoha upgrade'}
    <div
      data-testid="dashboard-upgrade-notice"
      role="status"
      aria-live="polite"
      class="glass-card-3d p-4 sm:p-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between border"
      style="border-color: color-mix(in srgb, var(--theme-focus) 42%, var(--am-line-strong));"
    >
      <div class="flex items-start gap-3 min-w-0">
        <div
          class="w-9 h-9 rounded-[12px] flex items-center justify-center shrink-0 text-white"
          style="background: var(--theme-4gradient); box-shadow: 0 3px 0 color-mix(in srgb, var(--theme-grad-1) 68%, #0b0e14);"
          aria-hidden="true"
        >
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5-5m0 0l5 5m-5-5v12" />
          </svg>
        </div>
        <div class="space-y-1 min-w-0">
          <p class="font-display text-sm sm:text-[15px] font-extrabold tracking-tight" style="color: var(--am-ink);">
            Upgrade Available: v{latestVer} (current v{currentVer})
          </p>
          <p class="text-xs font-medium leading-relaxed break-words" style="color: var(--am-ink-2);">
            Auto-upgrade is disabled. Upgrade manually in your terminal:
            <code
              class="am-well-pill inline-block ml-1 px-2.5 py-0.5 text-[11.5px] font-mono font-bold select-all"
              style="color: var(--am-ink);"
            >{upgradeCmd}</code>
          </p>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2 shrink-0">
        <button
          type="button"
          onclick={checkVersionNow}
          disabled={manualCheckingVersion}
          data-testid="dashboard-upgrade-check-btn"
          class="btn-3d px-3.5 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {manualCheckingVersion ? 'Checking…' : 'Check Now'}
        </button>
        <button
          type="button"
          onclick={() => { dismissedVersion = rawLatestVersion; }}
          data-testid="dashboard-upgrade-dismiss-btn"
          class="btn-3d-secondary px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
        >
          Dismiss
        </button>
      </div>
    </div>
  {/if}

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
              <h3 class="font-display text-[17px] font-bold" style="color: var(--am-ink);">Telemetry Wave</h3>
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
            <span class="am-well-pill inline-flex items-center px-2.5 py-1 font-semibold" style="color: var(--theme-focus);">
              CPU {metrics.system?.cpu?.system_pct ?? 0}%
            </span>
            <span class="am-well-pill inline-flex items-center px-2.5 py-1 font-semibold" style="color: var(--theme-link);">
              RAM {metrics.system?.memory?.used_pct ?? 0}%
            </span>
            <span class="am-well-pill inline-flex items-center px-2.5 py-1 font-semibold" style="color: var(--theme-success);">
              Proc {metrics.system?.cpu?.process_pct ?? 0}%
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
        <KonohaMetricsGrid features={metrics.features || {}} />
      </div>
      <div use:motionReveal={{ y: 16, duration: 440, delay: 100 }}>
        <CveOverviewCard />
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
