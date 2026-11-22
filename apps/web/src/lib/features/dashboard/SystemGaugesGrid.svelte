<script>
  import { createMetricTween } from '#lib/shared/motion/index.js';
  import { formatBytes, formatUptime, ringStroke } from './dashboardFormatters.js';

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

<div class="grid grid-cols-1 lg:grid-cols-4 gap-4 perspective-container">
  <div class="metric-card-3d p-6 rounded-3xl border flex flex-col items-center" style="border-color: color-mix(in srgb, var(--theme-grad-1) 30%, var(--color-border));">
    <div class="flex items-center justify-between w-full">
      <p class="text-xs font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">CPU Utilization</p>
      <span class="px-2 py-0.5 rounded-full text-[10px] font-bold font-mono gradient-badge">Gauge</span>
    </div>
    <div class="relative w-40 h-40 my-3">
      <svg viewBox="0 0 42 42" class="w-full h-full -rotate-90 overflow-visible">
        <circle cx="21" cy="21" r="15.915" fill="none" stroke="var(--theme-gauge-track)" stroke-width="4" />
        <circle
          cx="21"
          cy="21"
          r="15.915"
          fill="none"
          stroke="url(#dashboard-3d-gauge-grad)"
          stroke-width="4"
          stroke-linecap="round"
          stroke-dasharray="100"
          stroke-dashoffset={ringStroke(cpuTween.current).strokeDashoffset}
          class="metric-gauge-3d"
        />
      </svg>
      <div class="absolute inset-0 m-auto w-24 h-24 flex flex-col items-center justify-center rounded-full gauge-center-3d pointer-events-none">
        <span class="text-2xl font-black tabular-nums font-mono" style="color: var(--color-text);">{metrics.system.cpu.system_pct ?? '—'}%</span>
        <span class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">System</span>
      </div>
    </div>
    <div class="grid grid-cols-3 gap-2 w-full text-center">
      {#each [
        { label: '1m', val: metrics.system.cpu.load_avg_1m, grad: 'var(--theme-grad-1)' },
        { label: '5m', val: metrics.system.cpu.load_avg_5m, grad: 'var(--theme-grad-2)' },
        { label: '15m', val: metrics.system.cpu.load_avg_15m, grad: 'var(--theme-grad-3)' }
      ] as load}
        <div class="rounded-xl border p-2" style="border-color: color-mix(in srgb, var(--theme-grad-2) 20%, var(--color-border)); background: color-mix(in srgb, {load.grad} 3%, var(--color-surface));">
          <p class="text-[10px] font-bold uppercase" style="color: var(--color-text-muted);">{load.label}</p>
          <p class="text-sm font-black tabular-nums font-mono" style="color: var(--color-text);">{load.val ?? '—'}</p>
        </div>
      {/each}
    </div>
  </div>

  <div class="metric-card-3d p-6 rounded-3xl border flex flex-col items-center" style="border-color: color-mix(in srgb, var(--theme-grad-2) 30%, var(--color-border));">
    <div class="flex items-center justify-between w-full">
      <p class="text-xs font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">Memory Utilization</p>
      <span class="px-2 py-0.5 rounded-full text-[10px] font-bold font-mono gradient-badge">RAM</span>
    </div>
    <div class="relative w-40 h-40 my-3">
      <svg viewBox="0 0 42 42" class="w-full h-full -rotate-90 overflow-visible">
        <circle cx="21" cy="21" r="15.915" fill="none" stroke="var(--theme-gauge-track)" stroke-width="4" />
        <circle
          cx="21"
          cy="21"
          r="15.915"
          fill="none"
          stroke="url(#dashboard-3d-gauge-grad)"
          stroke-width="4"
          stroke-linecap="round"
          stroke-dasharray="100"
          stroke-dashoffset={ringStroke(memTween.current).strokeDashoffset}
          class="metric-gauge-3d"
        />
      </svg>
      <div class="absolute inset-0 m-auto w-24 h-24 flex flex-col items-center justify-center rounded-full gauge-center-3d pointer-events-none">
        <span class="text-2xl font-black tabular-nums font-mono" style="color: var(--color-text);">{metrics.system.memory.used_pct}%</span>
        <span class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Used</span>
      </div>
    </div>
    <div class="w-full space-y-1.5 text-center">
      <p class="text-xs font-mono" style="color: var(--color-text-muted);">Free {formatBytes(metrics.system.memory.free_bytes)}</p>
      <div class="h-2.5 rounded-full overflow-hidden progress-track-3d">
        <div class="h-full rounded-full transition-all duration-500 progress-fill-3d" style="width: {metrics.system.memory.used_pct}%;"></div>
      </div>
    </div>
  </div>

  <div class="metric-card-3d p-6 rounded-3xl border flex flex-col items-center" style="border-color: color-mix(in srgb, var(--theme-grad-3) 30%, var(--color-border));">
    <div class="flex items-center justify-between w-full">
      <p class="text-xs font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">Disk Utilization</p>
      <span class="px-2 py-0.5 rounded-full text-[10px] font-bold font-mono gradient-badge">Storage</span>
    </div>
    <div class="relative w-40 h-40 my-3">
      <svg viewBox="0 0 42 42" class="w-full h-full -rotate-90 overflow-visible">
        <circle cx="21" cy="21" r="15.915" fill="none" stroke="var(--theme-gauge-track)" stroke-width="4" />
        <circle
          cx="21"
          cy="21"
          r="15.915"
          fill="none"
          stroke="url(#dashboard-3d-gauge-grad)"
          stroke-width="4"
          stroke-linecap="round"
          stroke-dasharray="100"
          stroke-dashoffset={ringStroke(diskTween.current).strokeDashoffset}
          class="metric-gauge-3d"
        />
      </svg>
      <div class="absolute inset-0 m-auto w-24 h-24 flex flex-col items-center justify-center rounded-full gauge-center-3d pointer-events-none">
        <span class="text-2xl font-black tabular-nums font-mono" style="color: var(--color-text);">{rootDisk?.used_pct ?? '—'}%</span>
        <span class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Root FS</span>
      </div>
    </div>
    <div class="w-full space-y-2">
      {#each metrics.system.disk?.mounts || [] as m}
        <div>
          <div class="flex justify-between text-[10px] font-mono mb-1" style="color: var(--color-text-muted);">
            <span class="truncate">{m.mount}</span>
            <span>{formatBytes(m.used_bytes)} / {formatBytes(m.total_bytes)}</span>
          </div>
          <div class="h-2 rounded-full overflow-hidden progress-track-3d">
            <div class="h-full rounded-full transition-all duration-500 progress-fill-3d" style="width: {m.used_pct ?? 0}%;"></div>
          </div>
        </div>
      {/each}
      {#if metrics.system.disk?.db_size_bytes}
        <p class="text-[10px] font-mono pt-1 text-center" style="color: var(--color-text-muted);">Konoha DB {formatBytes(metrics.system.disk.db_size_bytes)}</p>
      {/if}
    </div>
  </div>

  <div class="metric-card-3d p-6 rounded-3xl border" style="border-color: color-mix(in srgb, var(--theme-grad-4) 30%, var(--color-border));">
    <div class="flex items-center justify-between mb-4">
      <p class="text-xs font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">Host Information</p>
      <span class="w-2 h-2 rounded-full" style="background: var(--theme-grad-4);"></span>
    </div>
    <dl class="space-y-2.5 text-sm">
      <div class="flex justify-between gap-4">
        <dt class="font-medium" style="color: var(--color-text-muted);">Hostname</dt>
        <dd class="font-mono font-semibold truncate" style="color: var(--color-text);">{metrics.system.hostname}</dd>
      </div>
      <div class="flex justify-between gap-4">
        <dt class="font-medium" style="color: var(--color-text-muted);">Platform</dt>
        <dd class="font-mono font-semibold" style="color: var(--color-text);">{metrics.system.platform} / {metrics.system.arch}</dd>
      </div>
      <div class="flex justify-between gap-4">
        <dt class="font-medium" style="color: var(--color-text-muted);">Node.js</dt>
        <dd class="font-mono font-semibold" style="color: var(--color-text);">{metrics.system.node}</dd>
      </div>
      <div class="flex justify-between gap-4">
        <dt class="font-medium" style="color: var(--color-text-muted);">CPU Cores</dt>
        <dd class="font-mono font-semibold" style="color: var(--color-text);">{metrics.system.cpu.count}</dd>
      </div>
      <div class="flex justify-between gap-4">
        <dt class="font-medium" style="color: var(--color-text-muted);">OS Uptime</dt>
        <dd class="font-mono font-semibold" style="color: var(--color-text);">{formatUptime(metrics.system.os_uptime_seconds)}</dd>
      </div>
    </dl>
    <div class="mt-4 pt-4 border-t" style="border-color: var(--color-border);">
      <p class="text-[10px] font-bold uppercase tracking-wider mb-1" style="color: var(--color-text-muted);">CPU Model</p>
      <p class="text-xs font-mono leading-relaxed" style="color: var(--color-text);">{metrics.system.cpu.model || '—'}</p>
    </div>
  </div>
</div>
