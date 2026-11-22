<script>
  import { motionReveal } from '#lib/shared/motion/index.js';
  import { formatBytes, formatUptime, sparklineArea, sparklinePath, pctTone } from './dashboardFormatters.js';

  let { metrics, cpuHistory = [], procCpuHistory = [], memHistory = [], rootDisk = null } = $props();
</script>

<div
  class="grid grid-cols-2 lg:grid-cols-5 gap-4 perspective-container"
  use:motionReveal={{ staggerSelector: '.metric-card-3d', staggerMs: 35, y: 12 }}
>
  <div class="metric-card-3d p-5 rounded-2xl border transition-all" style="border-color: color-mix(in srgb, var(--theme-grad-1) 28%, var(--color-border));">
    <div class="flex items-center justify-between">
      <p class="text-[11px] font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">System CPU</p>
      <span class="w-2 h-2 rounded-full animate-pulse" style="background: var(--theme-grad-1);"></span>
    </div>
    <div class="flex items-end gap-1 mt-2">
      <span class="text-4xl font-black tabular-nums font-mono" style="color: {pctTone(metrics.system.cpu.system_pct)};">{metrics.system.cpu.system_pct ?? '—'}</span>
      <span class="text-lg font-bold mb-0.5" style="color: var(--color-text-muted);">%</span>
    </div>
    <svg viewBox="0 0 100 34" preserveAspectRatio="none" class="w-full h-10 mt-2">
      <path d={sparklineArea(cpuHistory)} fill="url(#dashboard-3d-sparkline-area)" />
      <path d={sparklinePath(cpuHistory)} fill="none" stroke="url(#dashboard-3d-stroke)" stroke-width="2" vector-effect="non-scaling-stroke" class="sparkline-3d-stroke" />
    </svg>
  </div>

  <div class="metric-card-3d p-5 rounded-2xl border transition-all" style="border-color: color-mix(in srgb, var(--theme-grad-2) 28%, var(--color-border));">
    <div class="flex items-center justify-between">
      <p class="text-[11px] font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">Konoha Process CPU</p>
      <span class="w-2 h-2 rounded-full animate-pulse" style="background: var(--theme-grad-2);"></span>
    </div>
    <div class="flex items-end gap-1 mt-2">
      <span class="text-4xl font-black tabular-nums font-mono" style="color: {pctTone(metrics.system.cpu.process_pct)};">{metrics.system.cpu.process_pct ?? '—'}</span>
      <span class="text-lg font-bold mb-0.5" style="color: var(--color-text-muted);">%</span>
    </div>
    <svg viewBox="0 0 100 34" preserveAspectRatio="none" class="w-full h-10 mt-2">
      <path d={sparklineArea(procCpuHistory)} fill="url(#dashboard-3d-sparkline-proc)" />
      <path d={sparklinePath(procCpuHistory)} fill="none" stroke="url(#dashboard-3d-stroke)" stroke-width="2" vector-effect="non-scaling-stroke" class="sparkline-3d-stroke" />
    </svg>
  </div>

  <div class="metric-card-3d p-5 rounded-2xl border transition-all" style="border-color: color-mix(in srgb, var(--theme-grad-3) 28%, var(--color-border));">
    <div class="flex items-center justify-between">
      <p class="text-[11px] font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">System Memory</p>
      <span class="w-2 h-2 rounded-full animate-pulse" style="background: var(--theme-grad-3);"></span>
    </div>
    <div class="flex items-end gap-1 mt-2">
      <span class="text-4xl font-black tabular-nums font-mono" style="color: {pctTone(metrics.system.memory.used_pct)};">{metrics.system.memory.used_pct}</span>
      <span class="text-lg font-bold mb-0.5" style="color: var(--color-text-muted);">%</span>
    </div>
    <svg viewBox="0 0 100 34" preserveAspectRatio="none" class="w-full h-10 mt-2">
      <path d={sparklineArea(memHistory)} fill="url(#dashboard-3d-sparkline-mem)" />
      <path d={sparklinePath(memHistory)} fill="none" stroke="url(#dashboard-3d-stroke)" stroke-width="2" vector-effect="non-scaling-stroke" class="sparkline-3d-stroke" />
    </svg>
    <p class="text-[11px] font-mono mt-1" style="color: var(--color-text-muted);">{formatBytes(metrics.system.memory.used_bytes)} / {formatBytes(metrics.system.memory.total_bytes)}</p>
  </div>

  <div class="metric-card-3d p-5 rounded-2xl border transition-all" style="border-color: color-mix(in srgb, var(--theme-grad-3) 28%, var(--color-border));">
    <div class="flex items-center justify-between">
      <p class="text-[11px] font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">GPU Telemetry</p>
      <span class="text-[10px] font-mono" style="color: var(--color-text-muted);">{metrics.system.gpu?.available ? (metrics.system.gpu.source ?? '') : ''}</span>
    </div>
    {#if metrics.system.gpu?.available}
      <div class="flex items-end gap-1 mt-2">
        <span class="text-4xl font-black tabular-nums font-mono" style="color: var(--color-text);">{metrics.system.gpu.utilization_pct ?? '—'}</span>
        <span class="text-lg font-bold mb-0.5" style="color: var(--color-text-muted);">%</span>
      </div>
      <p class="text-[11px] font-mono mt-2 truncate" title={metrics.system.gpu.name} style="color: var(--color-text-muted);">{metrics.system.gpu.name}</p>
      <p class="text-[11px] font-mono" style="color: var(--color-text-muted);">
        {#if metrics.system.gpu.vram_used_bytes != null}
          VRAM {formatBytes(metrics.system.gpu.vram_used_bytes)} / {formatBytes(metrics.system.gpu.vram_total_bytes)}
        {:else}
          VRAM {formatBytes(metrics.system.gpu.vram_total_bytes)}{metrics.system.gpu.unified_memory ? ' (unified)' : ''}
        {/if}
      </p>
    {:else}
      <div class="flex items-end gap-1 mt-2">
        <span class="text-2xl font-black font-mono" style="color: var(--color-text-muted);">Not available</span>
      </div>
      <p class="text-[11px] font-mono mt-2" style="color: var(--color-text-muted);">{metrics.system.gpu?.detail ?? 'No GPU telemetry source responded.'}</p>
    {/if}
  </div>

  <div class="metric-card-3d p-5 rounded-2xl border transition-all" style="border-color: color-mix(in srgb, var(--theme-grad-4) 28%, var(--color-border));">
    <div class="flex items-center justify-between">
      <p class="text-[11px] font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">Process Uptime</p>
      <span class="w-2 h-2 rounded-full animate-pulse" style="background: var(--theme-grad-4);"></span>
    </div>
    <div class="flex items-end gap-1 mt-2">
      <span class="text-3xl font-black tabular-nums font-mono" style="color: var(--color-text);">{formatUptime(metrics.system.uptime_seconds)}</span>
    </div>
    <p class="text-[11px] font-mono mt-3" style="color: var(--color-text-muted);">Heap {formatBytes(metrics.system.memory.process_heap_used_bytes)} / {formatBytes(metrics.system.memory.process_heap_total_bytes)}</p>
    <p class="text-[11px] font-mono" style="color: var(--color-text-muted);">RSS {formatBytes(metrics.system.memory.process_rss_bytes)}</p>
  </div>

  <div class="metric-card-3d p-5 rounded-2xl border transition-all" style="border-color: color-mix(in srgb, var(--theme-grad-1) 28%, var(--color-border));">
    <div class="flex items-center justify-between">
      <p class="text-[11px] font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">Disk (Root)</p>
      <span class="w-2 h-2 rounded-full animate-pulse" style="background: var(--theme-grad-1);"></span>
    </div>
    <div class="flex items-end gap-1 mt-2">
      <span class="text-4xl font-black tabular-nums font-mono" style="color: {pctTone(rootDisk?.used_pct)};">{rootDisk?.used_pct ?? '—'}</span>
      <span class="text-lg font-bold mb-0.5" style="color: var(--color-text-muted);">%</span>
    </div>
    <div class="h-2 rounded-full overflow-hidden progress-track-3d mt-3">
      <div class="h-full rounded-full transition-all duration-500 progress-fill-3d" style="width: {rootDisk?.used_pct ?? 0}%;"></div>
    </div>
    <p class="text-[11px] font-mono mt-1.5" style="color: var(--color-text-muted);">{rootDisk ? formatBytes(rootDisk.used_bytes) + ' / ' + formatBytes(rootDisk.total_bytes) : '—'}</p>
  </div>
</div>
