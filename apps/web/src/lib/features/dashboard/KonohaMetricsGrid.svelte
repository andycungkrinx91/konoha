<script lang="ts">
  import DashboardFeaturePanels from './DashboardFeaturePanels.svelte';
  import { formatTokens, formatPct, formatUsd, sdlcStatusColors } from './dashboardFormatters.ts';

  let { features }: { features: Record<string, any> } = $props();
</script>

<div class="metric-card-3d p-6">
  <div class="flex flex-wrap items-center justify-between gap-3 mb-5">
    <div class="flex items-center gap-3">
      <div
        class="w-10 h-10 rounded-[14px] flex items-center justify-center text-white shrink-0"
        style="background: var(--theme-4gradient); box-shadow: 0 3px 0 color-mix(in srgb, var(--theme-grad-1) 68%, #0b0e14), 0 8px 16px -4px color-mix(in srgb, var(--theme-grad-2) 45%, transparent);"
      >
        <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
        </svg>
      </div>
      <div>
        <h3 class="font-display text-lg font-extrabold tracking-tight" style="color: var(--am-ink);">Konoha Feature Metrics</h3>
        <p class="text-xs font-medium" style="color: var(--am-ink-2);">Real-time telemetry across MCP skills, agents, and gateways</p>
      </div>
    </div>
    <span class="text-[10.5px] font-bold uppercase tracking-widest px-3 py-1 rounded-full font-mono gradient-badge">Village Telemetry</span>
  </div>

  <div class="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5 perspective-container">
    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">Ninja Agents</p>
      <p class="font-display text-2xl font-extrabold tabular-nums mt-1" style="color: var(--am-ink);">{features.agents ?? 0}</p>
    </div>

    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">Skills Installed</p>
      <p class="font-display text-2xl font-extrabold tabular-nums mt-1" style="color: var(--am-ink);">{features.skills ?? 0}</p>
      <p class="text-[10.5px] font-mono mt-0.5" style="color: var(--am-ink-3);">{(features.skills ?? 0) - (features.vectorized_skills ?? 0)} awaiting embedding</p>
    </div>

    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">Vectorized Skills</p>
      <p class="font-display text-2xl font-extrabold tabular-nums mt-1" style="color: var(--theme-focus);">{features.vectorized_skills ?? 0}</p>
      <p class="text-[10.5px] font-mono mt-0.5" style="color: var(--am-ink-3);">{features.embedded_chunks ?? 0}/{features.vectors_total_chunks ?? 0} chunks</p>
    </div>

    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">Bridges Running</p>
      <p class="font-display text-2xl font-extrabold tabular-nums mt-1" style="color: var(--theme-success);">
        {features.bridges_running ?? 0}<span class="text-base" style="color: var(--am-ink-3);">/{features.bridges_total ?? 0}</span>
      </p>
      <p class="text-[10.5px] font-mono mt-0.5" style="color: var(--am-ink-3);">{features.bridges_enabled ?? 0} enabled</p>
    </div>

    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">SDLC Tasks</p>
      <p class="font-display text-2xl font-extrabold tabular-nums mt-1" style="color: var(--am-ink);">{features.sdlc_total ?? 0}</p>
      <div class="flex flex-wrap gap-1 mt-1.5">
        {#each Object.entries(features.sdlc_by_status || {}) as [status, count]}
          <span class="text-[9.5px] font-bold px-1.5 py-0.5 rounded-full font-mono" style="color: {sdlcStatusColors[status] || 'var(--am-ink-2)'}; background: color-mix(in srgb, {sdlcStatusColors[status] || 'var(--am-ink-2)'} 14%, transparent);">
            {status} {count}
          </span>
        {/each}
      </div>
      <p class="text-[10px] font-mono mt-1.5" style="color: var(--am-ink-3);">DoR {features.sdlc_dor_mode ?? 'advisory'} · review {features.sdlc_review_mode ?? 'self'}</p>
    </div>

    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">Clients Configured</p>
      <p class="font-display text-2xl font-extrabold tabular-nums mt-1" style="color: var(--am-ink);">
        {features.clients_configured ?? 0}<span class="text-base" style="color: var(--am-ink-3);">/{features.clients_total ?? 8}</span>
      </p>
    </div>

    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">Tokens Saved Today</p>
      <p class="font-display text-2xl font-extrabold tabular-nums mt-1" style="color: var(--theme-focus);">{formatTokens(features.savings_today_tokens)}</p>
      <p class="text-[10.5px] font-mono mt-0.5" style="color: var(--am-ink-3);">{features.savings_today_calls ?? 0} calls · {formatPct(features.savings_today_pct)} cut</p>
    </div>

    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">Tokens Saved All-Time</p>
      <p class="font-display text-2xl font-extrabold tabular-nums mt-1" style="color: var(--theme-focus);">{formatTokens(features.savings_alltime_tokens)}</p>
      <p class="text-[10.5px] font-mono mt-0.5" style="color: var(--am-ink-3);">{formatPct(features.savings_alltime_pct)} reduction</p>
    </div>

    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">Persona Memories</p>
      <p class="font-display text-2xl font-extrabold tabular-nums mt-1" style="color: var(--am-ink);">{features.persona_memories ?? 0}</p>
      <p class="text-[10.5px] font-mono mt-0.5" style="color: var(--am-ink-3);">{features.persona_projects ?? 0} projects</p>
    </div>

    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">Web Search Engine</p>
      <p class="font-display text-2xl font-extrabold mt-1" style="color: {features.search_engine_active ? 'var(--theme-success)' : 'var(--am-ink-3)'};">
        {features.search_engine_active ? 'ACTIVE' : 'IDLE'}
      </p>
      <p class="text-[10.5px] font-mono mt-0.5" style="color: var(--am-ink-3);">SearXNG chain</p>
    </div>

    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">Gateway (19999)</p>
      <p class="font-display text-2xl font-extrabold mt-1" style="color: {(features.bridges_total ?? 0) > 0 ? 'var(--theme-success)' : 'var(--am-ink-3)'};">ROUTED</p>
      <p class="text-[10.5px] font-mono mt-0.5" style="color: var(--am-ink-3);">Bridge Router</p>
    </div>

    <div class="am-well p-4">
      <p class="text-[11px] font-semibold" style="color: var(--am-ink-3);">MCP Servers</p>
      <p class="font-display text-2xl font-extrabold tabular-nums mt-1" style="color: var(--theme-focus);">2</p>
      <p class="text-[10.5px] font-mono mt-0.5" style="color: var(--am-ink-3);">konoha · aislop</p>
    </div>
  </div>

  <DashboardFeaturePanels {features} {formatTokens} {formatPct} {formatUsd} />
</div>
