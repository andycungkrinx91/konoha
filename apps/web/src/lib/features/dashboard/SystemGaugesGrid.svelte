<script lang="ts">
  import { createMetricTween } from '#lib/shared/motion/index.ts';
  import { formatBytes, formatUptime, ringStroke } from './dashboardFormatters.ts';

  let { metrics, rootDisk = null } = $props();

  const cpuTween = createMetricTween(0, 380);
  const memTween = createMetricTween(0, 380);
  const diskTween = createMetricTween(0, 380);

  $effect(() => {
    cpuTween.set(metrics?.system?.cpu?.system_pct ?? 0);
    memTween.set(metrics?.system?.memory?.used_pct ?? 0);
    diskTween.set(rootDisk?.used_pct ?? 0);
  });
</script>

<!-- Atmosphere Tactile Hardware Ring Gauges & Host Slab -->
<div class="grid grid-cols-1 lg:grid-cols-4 gap-5 perspective-container">
  <div class="metric-card-3d p-6 flex flex-col items-center">
    <div class="flex items-center justify-between w-full">
      <p class="font-display text-[15px] font-bold" style="color: var(--am-ink);">CPU Utilization</p>
      <span class="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold gradient-badge">Gauge</span>
    </div>
    <div class="relative w-40 h-40 my-4">
      <svg viewBox="0 0 42 42" class="w-full h-full -rotate-90 overflow-visible">
        <circle cx="21" cy="21" r="15.915" fill="none" stroke="var(--theme-gauge-track)" stroke-width="4.2" />
        <circle
          cx="21"
          cy="21"
          r="15.915"
          fill="none"
          stroke="url(#dashboard-3d-gauge-grad)"
          stroke-width="4.2"
          stroke-linecap="round"
          stroke-dasharray="100"
          stroke-dashoffset={ringStroke(cpuTween.current).strokeDashoffset}
          class="metric-gauge-3d"
        />
      </svg>
      <div class="absolute inset-0 m-auto w-24 h-24 flex flex-col items-center justify-center rounded-full gauge-center-3d pointer-events-none">
        <span class="font-display text-2xl font-extrabold tabular-nums" style="color: var(--am-ink);">{metrics.system.cpu.system_pct ?? '—'}%</span>
        <span class="text-[10px] font-semibold uppercase tracking-wider" style="color: var(--am-ink-3);">System</span>
      </div>
    </div>
    <div class="grid grid-cols-3 gap-2 w-full text-center">
      {#each [
        { label: '1m', val: metrics.system.cpu.load_avg_1m },
        { label: '5m', val: metrics.system.cpu.load_avg_5m },
        { label: '15m', val: metrics.system.cpu.load_avg_15m }
      ] as load}
        <div class="am-well py-2 px-1.5">
          <p class="text-[10px] font-semibold uppercase" style="color: var(--am-ink-3);">{load.label}</p>
          <p class="font-mono text-xs font-bold tabular-nums mt-0.5" style="color: var(--am-ink);">{load.val ?? '—'}</p>
        </div>
      {/each}
    </div>
  </div>

  <div class="metric-card-3d p-6 flex flex-col items-center">
    <div class="flex items-center justify-between w-full">
      <p class="font-display text-[15px] font-bold" style="color: var(--am-ink);">Memory Utilization</p>
      <span class="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold gradient-badge">RAM</span>
    </div>
    <div class="relative w-40 h-40 my-4">
      <svg viewBox="0 0 42 42" class="w-full h-full -rotate-90 overflow-visible">
        <circle cx="21" cy="21" r="15.915" fill="none" stroke="var(--theme-gauge-track)" stroke-width="4.2" />
        <circle
          cx="21"
          cy="21"
          r="15.915"
          fill="none"
          stroke="url(#dashboard-3d-gauge-grad)"
          stroke-width="4.2"
          stroke-linecap="round"
          stroke-dasharray="100"
          stroke-dashoffset={ringStroke(memTween.current).strokeDashoffset}
          class="metric-gauge-3d"
        />
      </svg>
      <div class="absolute inset-0 m-auto w-24 h-24 flex flex-col items-center justify-center rounded-full gauge-center-3d pointer-events-none">
        <span class="font-display text-2xl font-extrabold tabular-nums" style="color: var(--am-ink);">{metrics.system.memory.used_pct}%</span>
        <span class="text-[10px] font-semibold uppercase tracking-wider" style="color: var(--am-ink-3);">Used</span>
      </div>
    </div>
    <div class="w-full space-y-2 text-center mt-auto">
      <p class="text-xs font-mono" style="color: var(--am-ink-2);">Free {formatBytes(metrics.system.memory.free_bytes)}</p>
      <div class="h-2.5 rounded-full overflow-hidden progress-track-3d">
        <div class="h-full rounded-full transition-all duration-500 progress-fill-3d" style="width: {metrics.system.memory.used_pct}%;"></div>
      </div>
    </div>
  </div>

  <div class="metric-card-3d p-6 flex flex-col items-center">
    <div class="flex items-center justify-between w-full">
      <p class="font-display text-[15px] font-bold" style="color: var(--am-ink);">Disk Utilization</p>
      <span class="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold gradient-badge">Storage</span>
    </div>
    <div class="relative w-40 h-40 my-4">
      <svg viewBox="0 0 42 42" class="w-full h-full -rotate-90 overflow-visible">
        <circle cx="21" cy="21" r="15.915" fill="none" stroke="var(--theme-gauge-track)" stroke-width="4.2" />
        <circle
          cx="21"
          cy="21"
          r="15.915"
          fill="none"
          stroke="url(#dashboard-3d-gauge-grad)"
          stroke-width="4.2"
          stroke-linecap="round"
          stroke-dasharray="100"
          stroke-dashoffset={ringStroke(diskTween.current).strokeDashoffset}
          class="metric-gauge-3d"
        />
      </svg>
      <div class="absolute inset-0 m-auto w-24 h-24 flex flex-col items-center justify-center rounded-full gauge-center-3d pointer-events-none">
        <span class="font-display text-2xl font-extrabold tabular-nums" style="color: var(--am-ink);">{rootDisk?.used_pct ?? '—'}%</span>
        <span class="text-[10px] font-semibold uppercase tracking-wider" style="color: var(--am-ink-3);">Root FS</span>
      </div>
    </div>
    <div class="w-full space-y-2 mt-auto">
      {#each metrics.system.disk?.mounts || [] as m}
        <div>
          <div class="flex justify-between text-[10.5px] font-mono mb-1" style="color: var(--am-ink-2);">
            <span class="truncate">{m.mount}</span>
            <span>{formatBytes(m.used_bytes)} / {formatBytes(m.total_bytes)}</span>
          </div>
          <div class="h-2 rounded-full overflow-hidden progress-track-3d">
            <div class="h-full rounded-full transition-all duration-500 progress-fill-3d" style="width: {m.used_pct ?? 0}%;"></div>
          </div>
        </div>
      {/each}
      {#if metrics.system.disk?.db_size_bytes}
        <p class="text-[10.5px] font-mono pt-1 text-center" style="color: var(--am-ink-3);">Konoha DB {formatBytes(metrics.system.disk.db_size_bytes)}</p>
      {/if}
    </div>
  </div>

  <div class="metric-card-3d p-6 flex flex-col justify-between">
    <div>
      <div class="flex items-center justify-between mb-4">
        <p class="font-display text-[15px] font-bold" style="color: var(--am-ink);">Host Information</p>
        <span class="w-2.5 h-2.5 rounded-full" style="background: var(--theme-4gradient);"></span>
      </div>
      <dl class="space-y-2.5 text-[13px]">
        <div class="flex justify-between gap-4">
          <dt class="font-medium" style="color: var(--am-ink-3);">Hostname</dt>
          <dd class="font-mono font-semibold truncate" style="color: var(--am-ink);">{metrics.system.hostname}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="font-medium" style="color: var(--am-ink-3);">Platform</dt>
          <dd class="font-mono font-semibold truncate" style="color: var(--am-ink);">{metrics.system.platform} / {metrics.system.arch}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="font-medium" style="color: var(--am-ink-3);">Node.js</dt>
          <dd class="font-mono font-semibold truncate" style="color: var(--am-ink);">{metrics.system.node}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="font-medium" style="color: var(--am-ink-3);">CPU Cores</dt>
          <dd class="font-mono font-semibold truncate" style="color: var(--am-ink);">{metrics.system.cpu.count}</dd>
        </div>
        <div class="flex justify-between gap-4">
          <dt class="font-medium" style="color: var(--am-ink-3);">OS Uptime</dt>
          <dd class="font-mono font-semibold truncate" style="color: var(--am-ink);">{formatUptime(metrics.system.os_uptime_seconds)}</dd>
        </div>
      </dl>
    </div>

    <div class="mt-4 pt-3.5 border-t" style="border-color: var(--am-line);">
      <p class="text-[10.5px] font-semibold uppercase tracking-wider mb-1" style="color: var(--am-ink-3);">CPU Model</p>
      <p class="text-xs font-mono leading-relaxed" style="color: var(--am-ink);">{metrics.system.cpu.model || '—'}</p>
    </div>
  </div>
</div>
