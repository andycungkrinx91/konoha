<script>
  import { motionReveal } from '#lib/shared/motion/index.js';
  import { formatBytes, formatUptime, sparklineArea, sparklinePath, pctTone } from './dashboardFormatters.js';

  let { metrics, cpuHistory = [], procCpuHistory = [], memHistory = [], rootDisk = null } = $props();

  const diskPips = $derived.by(() => {
    const filled = Math.round(((rootDisk?.used_pct ?? 0) / 100) * 10);
    return Array.from({ length: 10 }, (_, idx) => idx < filled);
  });
</script>

<!-- Atmosphere Sculptural KPI Telemetry Grid -->
<div
  class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-5 perspective-container"
  use:motionReveal={{ staggerSelector: '.metric-card-3d', staggerMs: 40, y: 12 }}
>
  <div class="metric-card-3d p-5 flex flex-col justify-between gap-3">
    <div class="flex items-center justify-between">
      <p class="text-[12.5px] font-semibold" style="color: var(--am-ink-2);">System CPU</p>
      <span class="w-2.5 h-2.5 rounded-full animate-pulse" style="background: var(--theme-grad-1);"></span>
    </div>
    <div class="flex items-baseline gap-1">
      <span class="font-display text-4xl font-extrabold tabular-nums leading-none" style="color: {pctTone(metrics.system.cpu.system_pct)};">
        {metrics.system.cpu.system_pct ?? '—'}
      </span>
      <span class="text-base font-bold" style="color: var(--am-ink-3);">%</span>
    </div>
    <svg viewBox="0 0 100 34" preserveAspectRatio="none" class="w-full h-10 mt-1">
      <path d={sparklineArea(cpuHistory)} fill="url(#dashboard-3d-sparkline-area)" />
      <path d={sparklinePath(cpuHistory)} fill="none" stroke="url(#dashboard-3d-stroke)" stroke-width="2.2" vector-effect="non-scaling-stroke" class="sparkline-3d-stroke" />
    </svg>
  </div>

  <div class="metric-card-3d p-5 flex flex-col justify-between gap-3">
    <div class="flex items-center justify-between">
      <p class="text-[12.5px] font-semibold" style="color: var(--am-ink-2);">Konoha Process CPU</p>
      <span class="w-2.5 h-2.5 rounded-full animate-pulse" style="background: var(--theme-grad-2);"></span>
    </div>
    <div class="flex items-baseline gap-1">
      <span class="font-display text-4xl font-extrabold tabular-nums leading-none" style="color: {pctTone(metrics.system.cpu.process_pct)};">
        {metrics.system.cpu.process_pct ?? '—'}
      </span>
      <span class="text-base font-bold" style="color: var(--am-ink-3);">%</span>
    </div>
    <svg viewBox="0 0 100 34" preserveAspectRatio="none" class="w-full h-10 mt-1">
      <path d={sparklineArea(procCpuHistory)} fill="url(#dashboard-3d-sparkline-proc)" />
      <path d={sparklinePath(procCpuHistory)} fill="none" stroke="url(#dashboard-3d-stroke)" stroke-width="2.2" vector-effect="non-scaling-stroke" class="sparkline-3d-stroke" />
    </svg>
  </div>

  <div class="metric-card-3d p-5 flex flex-col justify-between gap-2.5">
    <div class="flex items-center justify-between">
      <p class="text-[12.5px] font-semibold" style="color: var(--am-ink-2);">System Memory</p>
      <span class="w-2.5 h-2.5 rounded-full animate-pulse" style="background: var(--theme-grad-3);"></span>
    </div>
    <div class="flex items-baseline gap-1">
      <span class="font-display text-4xl font-extrabold tabular-nums leading-none" style="color: {pctTone(metrics.system.memory.used_pct)};">
        {metrics.system.memory.used_pct}
      </span>
      <span class="text-base font-bold" style="color: var(--am-ink-3);">%</span>
    </div>
    <svg viewBox="0 0 100 34" preserveAspectRatio="none" class="w-full h-9">
      <path d={sparklineArea(memHistory)} fill="url(#dashboard-3d-sparkline-mem)" />
      <path d={sparklinePath(memHistory)} fill="none" stroke="url(#dashboard-3d-stroke)" stroke-width="2.2" vector-effect="non-scaling-stroke" class="sparkline-3d-stroke" />
    </svg>
    <p class="text-[11px] font-mono truncate" style="color: var(--am-ink-3);">
      {formatBytes(metrics.system.memory.used_bytes)} / {formatBytes(metrics.system.memory.total_bytes)}
    </p>
  </div>

  <div class="metric-card-3d p-5 flex flex-col justify-between gap-2.5">
    <div class="flex items-center justify-between gap-1.5 min-w-0">
      <p class="text-[12.5px] font-semibold truncate" style="color: var(--am-ink-2);">GPU Telemetry</p>
      {#if metrics.system.gpu?.available && metrics.system.gpu.source}
        <span class="am-well-pill px-2 py-0.5 text-[9.5px] font-mono whitespace-nowrap shrink-0" style="color: var(--am-ink-3);">{metrics.system.gpu.source}</span>
      {/if}
    </div>
    {#if metrics.system.gpu?.available}
      <div class="flex items-baseline gap-1">
        <span class="font-display text-4xl font-extrabold tabular-nums leading-none" style="color: var(--am-ink);">
          {metrics.system.gpu.utilization_pct ?? '—'}
        </span>
        <span class="text-base font-bold" style="color: var(--am-ink-3);">%</span>
      </div>
      <div class="space-y-0.5">
        <p class="text-[11.5px] font-semibold truncate" title={metrics.system.gpu.name} style="color: var(--am-ink-2);">{metrics.system.gpu.name}</p>
        <p class="text-[11px] font-mono truncate" style="color: var(--am-ink-3);">
          {#if metrics.system.gpu.vram_used_bytes != null}
            VRAM {formatBytes(metrics.system.gpu.vram_used_bytes)} / {formatBytes(metrics.system.gpu.vram_total_bytes)}
          {:else}
            VRAM {formatBytes(metrics.system.gpu.vram_total_bytes)}{metrics.system.gpu.unified_memory ? ' (unified)' : ''}
          {/if}
        </p>
      </div>
    {:else}
      <div class="flex items-baseline gap-1">
        <span class="font-display text-2xl font-bold" style="color: var(--am-ink-3);">Not available</span>
      </div>
      <p class="text-[11px] font-mono leading-snug" style="color: var(--am-ink-3);">
        {metrics.system.gpu?.detail ?? 'No GPU telemetry source responded.'}
      </p>
    {/if}
  </div>

  <div class="metric-card-3d p-5 flex flex-col justify-between gap-2.5">
    <div class="flex items-center justify-between">
      <p class="text-[12.5px] font-semibold" style="color: var(--am-ink-2);">Process Uptime</p>
      <span class="w-2.5 h-2.5 rounded-full animate-pulse" style="background: var(--theme-grad-4);"></span>
    </div>
    <div class="flex items-baseline gap-1">
      <span class="font-display text-3xl font-extrabold tabular-nums leading-none" style="color: var(--am-ink);">
        {formatUptime(metrics.system.uptime_seconds)}
      </span>
    </div>
    <div class="space-y-0.5">
      <p class="text-[11px] font-mono truncate" style="color: var(--am-ink-3);">
        Heap {formatBytes(metrics.system.memory.process_heap_used_bytes)} / {formatBytes(metrics.system.memory.process_heap_total_bytes)}
      </p>
      <p class="text-[11px] font-mono truncate" style="color: var(--am-ink-3);">
        RSS {formatBytes(metrics.system.memory.process_rss_bytes)}
      </p>
    </div>
  </div>

  <div class="metric-card-3d p-5 flex flex-col justify-between gap-2.5">
    <div class="flex items-center justify-between">
      <p class="text-[12.5px] font-semibold" style="color: var(--am-ink-2);">Disk (Root)</p>
      <span class="w-2.5 h-2.5 rounded-full animate-pulse" style="background: var(--theme-grad-1);"></span>
    </div>
    <div class="flex items-baseline gap-1">
      <span class="font-display text-4xl font-extrabold tabular-nums leading-none" style="color: {pctTone(rootDisk?.used_pct)};">
        {rootDisk?.used_pct ?? '—'}
      </span>
      <span class="text-base font-bold" style="color: var(--am-ink-3);">%</span>
    </div>
    <!-- Atmosphere 10-pip tactile bar indicator -->
    <div class="grid grid-cols-10 gap-1 pt-1" aria-hidden="true">
      {#each diskPips as active}
        <span
          class="h-2 rounded-full transition-all duration-300"
          style="background: {active ? 'var(--theme-4gradient-bar)' : 'var(--am-well-bg)'}; box-shadow: {active ? '0 2px 5px color-mix(in srgb, var(--theme-grad-2) 45%, transparent)' : 'var(--am-well-sm)'};"
        ></span>
      {/each}
    </div>
    <p class="text-[11px] font-mono truncate" style="color: var(--am-ink-3);">
      {rootDisk ? formatBytes(rootDisk.used_bytes) + ' / ' + formatBytes(rootDisk.total_bytes) : '—'}
    </p>
  </div>
</div>
