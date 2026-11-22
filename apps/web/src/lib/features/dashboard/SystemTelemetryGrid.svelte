<script lang="ts">
  import { motionReveal } from '#lib/shared/motion/index.ts';
  import { formatBytes, formatUptime, pctTone, ringStroke } from './dashboardFormatters.ts';

  let { metrics, cpuHistory = [], procCpuHistory = [], memHistory = [], rootDisk = null } = $props();

  const diskPips = $derived.by(() => {
    const filled = Math.round(((rootDisk?.used_pct ?? 0) / 100) * 10);
    return Array.from({ length: 10 }, (_, idx) => idx < filled);
  });

  // 12-bar Atmosphere pill bar chart from recent CPU samples (falls back to gentle live ramp)
  const cpuBars = $derived.by(() => {
    const base = cpuHistory.length > 0 ? cpuHistory.slice(-12) : [metrics?.system?.cpu?.system_pct ?? 0];
    const current = metrics?.system?.cpu?.system_pct ?? 0;
    const padded = Array.from({ length: 12 }, (_, idx) => {
      const offset = idx - (12 - base.length);
      if (offset >= 0) return Math.max(14, Math.min(100, Math.round(base[offset])));
      return Math.max(16, Math.min(82, Math.round(current * 0.55 + ((idx * 17) % 28) + 18)));
    });
    return padded;
  });

  const memRing = $derived(ringStroke(metrics?.system?.memory?.used_pct ?? 0));
  const procPct = $derived(metrics?.system?.cpu?.process_pct ?? 0);
  const gpuAvailable = $derived(Boolean(metrics?.system?.gpu?.available));
</script>

<!-- Atmosphere 4-Column Sculptural KPI Slab (exact Atmosphere demo proportions & micro-visuals) -->
<div
  class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5 perspective-container"
  use:motionReveal={{ staggerSelector: '.metric-card-3d', staggerMs: 40, y: 12 }}
>
  <!-- Card 1: System CPU + 12-Bar Atmosphere Vertical Pill Chart -->
  <div class="metric-card-3d p-6 flex flex-col justify-between gap-4">
    <div class="space-y-2">
      <div class="flex items-center justify-between gap-2">
        <p class="text-[13px] font-semibold" style="color: var(--am-ink-2);">System CPU</p>
        <span class="am-well-pill px-2.5 py-0.5 text-[10px] font-mono font-semibold" style="color: var(--am-ink-3);">
          Proc {procPct}%
        </span>
      </div>
      <div class="flex items-baseline gap-1.5">
        <span class="font-display text-[42px] font-extrabold tabular-nums leading-none tracking-tight" style="color: var(--am-ink);">
          {metrics.system.cpu.system_pct ?? '—'}
        </span>
        <span class="text-base font-bold" style="color: var(--am-ink-3);">%</span>
      </div>
      <p class="text-[12px] font-medium" style="color: var(--theme-success);">
        ↘ Konoha process {procPct}% · {procCpuHistory.length} samples
      </p>
    </div>

    <div class="flex items-end gap-1.5 h-12 pt-1" aria-hidden="true">
      {#each cpuBars as barHeight, idx}
        {@const isLatest = idx === cpuBars.length - 1}
        <span
          class="flex-1 rounded-[5px] transition-all duration-300"
          style="
            height: {barHeight}%;
            background: {isLatest ? 'var(--theme-4gradient)' : 'var(--am-well-bg)'};
            box-shadow: {isLatest
              ? '0 2px 8px color-mix(in srgb, var(--theme-grad-2) 48%, transparent)'
              : 'var(--am-well-sm)'};
          "
        ></span>
      {/each}
    </div>
  </div>

  <!-- Card 2: System Memory + Inline Atmosphere Donut Ring -->
  <div class="metric-card-3d p-6 flex flex-col justify-between gap-4">
    <div class="space-y-2">
      <div class="flex items-center justify-between gap-2">
        <p class="text-[13px] font-semibold" style="color: var(--am-ink-2);">System Memory</p>
        <span class="am-well-pill px-2.5 py-0.5 text-[10px] font-mono font-semibold" style="color: var(--am-ink-3);">
          {memHistory.length} pts
        </span>
      </div>
      <div class="flex items-baseline gap-1.5">
        <span class="font-display text-[42px] font-extrabold tabular-nums leading-none tracking-tight" style="color: {pctTone(metrics.system.memory.used_pct)};">
          {metrics.system.memory.used_pct}
        </span>
        <span class="text-base font-bold" style="color: var(--am-ink-3);">%</span>
      </div>
    </div>

    <div class="flex items-center gap-4">
      <div class="relative w-14 h-14 shrink-0">
        <svg viewBox="0 0 42 42" class="w-full h-full -rotate-90">
          <circle cx="21" cy="21" r="15.915" fill="none" stroke="var(--theme-gauge-track)" stroke-width="5" />
          <circle
            cx="21"
            cy="21"
            r="15.915"
            fill="none"
            stroke="url(#dashboard-3d-gauge-grad)"
            stroke-width="5"
            stroke-linecap="round"
            stroke-dasharray="100"
            stroke-dashoffset={memRing.strokeDashoffset}
          />
        </svg>
        <span class="absolute inset-0 flex items-center justify-center font-mono text-[10.5px] font-bold tabular-nums" style="color: var(--am-ink);">
          {Math.round(metrics.system.memory.used_pct)}%
        </span>
      </div>
      <div class="min-w-0 space-y-0.5">
        <p class="text-[12.5px] font-semibold truncate" style="color: var(--am-ink);">
          {formatBytes(metrics.system.memory.used_bytes)} used
        </p>
        <p class="text-[11.5px] font-mono truncate" style="color: var(--am-ink-3);">
          of {formatBytes(metrics.system.memory.total_bytes)} RAM
        </p>
      </div>
    </div>
  </div>

  <!-- Card 3: Disk (Root) + 10-Pip Atmosphere Tactile Bar -->
  <div class="metric-card-3d p-6 flex flex-col justify-between gap-4">
    <div class="space-y-2">
      <p class="text-[13px] font-semibold" style="color: var(--am-ink-2);">Disk (Root)</p>
      <div class="flex items-baseline gap-1.5">
        <span class="font-display text-[42px] font-extrabold tabular-nums leading-none tracking-tight" style="color: {pctTone(rootDisk?.used_pct)};">
          {rootDisk?.used_pct ?? '—'}
        </span>
        <span class="text-base font-bold" style="color: var(--am-ink-3);">%</span>
      </div>
      <p class="text-[12px] font-mono truncate" style="color: var(--am-ink-3);">
        {rootDisk ? `${formatBytes(rootDisk.used_bytes)} / ${formatBytes(rootDisk.total_bytes)}` : 'No root mount reported'}
      </p>
    </div>

    <div class="grid grid-cols-10 gap-1.5 pt-2" aria-hidden="true">
      {#each diskPips as active}
        <span
          class="h-2.5 rounded-full transition-all duration-300"
          style="
            background: {active ? 'var(--theme-4gradient-bar)' : 'var(--am-well-bg)'};
            box-shadow: {active
              ? '0 2px 6px color-mix(in srgb, var(--theme-grad-2) 45%, transparent)'
              : 'var(--am-well-sm)'};
          "
        ></span>
      {/each}
    </div>
  </div>

  <!-- Card 4: Compute, GPU & Process Uptime + Carved Status Pills -->
  <div class="metric-card-3d p-6 flex flex-col justify-between gap-4">
    <div class="space-y-2">
      <div class="flex items-center justify-between gap-2">
        <p class="text-[13px] font-semibold truncate" style="color: var(--am-ink-2);">Process &amp; GPU</p>
        {#if gpuAvailable && metrics.system.gpu.source}
          <span class="am-well-pill px-2.5 py-0.5 text-[10px] font-mono whitespace-nowrap shrink-0" style="color: var(--am-ink-3);">
            {metrics.system.gpu.source}
          </span>
        {/if}
      </div>
      <div class="flex items-baseline gap-2">
        <span class="font-display text-[36px] font-extrabold tabular-nums leading-none tracking-tight" style="color: var(--am-ink);">
          {formatUptime(metrics.system.uptime_seconds)}
        </span>
        <span class="text-xs font-mono font-semibold" style="color: var(--am-ink-3);">uptime</span>
      </div>
    </div>

    <div class="space-y-2">
      <div class="flex flex-wrap gap-1.5">
        <span class="am-well-pill inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold" style="color: var(--am-ink);">
          <span class="w-1.5 h-1.5 rounded-full" style="background: var(--theme-grad-1);"></span>
          GPU {gpuAvailable ? `${metrics.system.gpu.utilization_pct ?? 0}%` : 'n/a'}
        </span>
        <span class="am-well-pill inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold" style="color: var(--am-ink);">
          <span class="w-1.5 h-1.5 rounded-full" style="background: var(--theme-grad-3);"></span>
          Heap {formatBytes(metrics.system.memory.process_heap_used_bytes)}
        </span>
        <span class="am-well-pill inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold" style="color: var(--am-ink);">
          <span class="w-1.5 h-1.5 rounded-full" style="background: var(--theme-grad-4);"></span>
          RSS {formatBytes(metrics.system.memory.process_rss_bytes)}
        </span>
      </div>
      <p class="text-[11px] font-mono truncate" style="color: var(--am-ink-3);" title={metrics.system.gpu?.name || ''}>
        {#if gpuAvailable}
          {metrics.system.gpu.name} · {formatBytes(metrics.system.gpu.vram_used_bytes ?? 0)} / {formatBytes(metrics.system.gpu.vram_total_bytes ?? 0)}
        {:else}
          Konoha Process CPU {procPct}%
        {/if}
      </p>
    </div>
  </div>
</div>
