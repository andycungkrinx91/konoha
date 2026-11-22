<script>
  import DashboardFeaturePanels from './DashboardFeaturePanels.svelte';
  import { formatTokens, formatPct, formatUsd, sdlcStatusColors } from './dashboardFormatters.js';

  let { features } = $props();
</script>

<div class="metric-card-3d p-6 rounded-3xl border" style="border-color: color-mix(in srgb, var(--theme-grad-1) 32%, var(--color-border));">
  <div class="flex items-center justify-between mb-5">
    <div class="flex items-center gap-3">
      <div class="w-9 h-9 rounded-xl flex items-center justify-center text-white" style="background: var(--theme-4gradient); box-shadow: 0 4px 12px color-mix(in srgb, var(--theme-grad-1) 40%, transparent);">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
        </svg>
      </div>
      <div>
        <h3 class="text-lg font-black tracking-tight" style="color: var(--color-text);">Konoha Feature Metrics</h3>
        <p class="text-xs font-semibold" style="color: var(--color-text-muted);">Real-time telemetry across MCP skills, agents, and gateways</p>
      </div>
    </div>
    <span class="text-[10px] font-bold uppercase tracking-widest px-3 py-1 rounded-full font-mono gradient-badge">Village Telemetry</span>
  </div>

  <div class="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 perspective-container">
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-1) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Ninja Agents</p>
      <p class="text-2xl font-black tabular-nums font-mono mt-1" style="color: var(--color-text);">{features.agents ?? 0}</p>
    </div>
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-2) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Skills Installed</p>
      <p class="text-2xl font-black tabular-nums font-mono mt-1" style="color: var(--color-text);">{features.skills ?? 0}</p>
      <p class="text-[10px] font-mono" style="color: var(--color-text-muted);">{(features.skills ?? 0) - (features.vectorized_skills ?? 0)} awaiting embedding</p>
    </div>
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-3) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Vectorized Skills</p>
      <p class="text-2xl font-black tabular-nums font-mono mt-1" style="color: var(--color-primary);">{features.vectorized_skills ?? 0}</p>
      <p class="text-[10px] font-mono" style="color: var(--color-text-muted);">{features.embedded_chunks ?? 0}/{features.vectors_total_chunks ?? 0} chunks embedded</p>
    </div>
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-4) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Bridges Running</p>
      <p class="text-2xl font-black tabular-nums font-mono mt-1" style="color: var(--theme-success);">{features.bridges_running ?? 0}<span class="text-base" style="color: var(--color-text-muted);">/{features.bridges_total ?? 0}</span></p>
      <p class="text-[10px] font-mono" style="color: var(--color-text-muted);">{features.bridges_enabled ?? 0} enabled</p>
    </div>
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-1) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">SDLC Tasks</p>
      <p class="text-2xl font-black tabular-nums font-mono mt-1" style="color: var(--color-text);">{features.sdlc_total ?? 0}</p>
      <div class="flex flex-wrap gap-1 mt-1.5">
        {#each Object.entries(features.sdlc_by_status || {}) as [status, count]}
          <span class="text-[9px] font-bold px-1.5 py-0.5 rounded-full font-mono" style="color: {sdlcStatusColors[status] || 'var(--theme-text-secondary)'}; background: color-mix(in srgb, {sdlcStatusColors[status] || 'var(--theme-text-secondary)'} 12%, transparent);">
            {status} {count}
          </span>
        {/each}
      </div>
      <p class="text-[10px] font-mono mt-1.5" style="color: var(--color-text-muted);">DoR {features.sdlc_dor_mode ?? 'advisory'} · review {features.sdlc_review_mode ?? 'self'}</p>
    </div>
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-2) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Clients Configured</p>
      <p class="text-2xl font-black tabular-nums font-mono mt-1" style="color: var(--color-text);">{features.clients_configured ?? 0}<span class="text-base" style="color: var(--color-text-muted);">/{features.clients_total ?? 8}</span></p>
    </div>
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-3) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Tokens Saved Today</p>
      <p class="text-2xl font-black tabular-nums font-mono mt-1" style="color: var(--color-accent);">{formatTokens(features.savings_today_tokens)}</p>
      <p class="text-[10px] font-mono" style="color: var(--color-text-muted);">{features.savings_today_calls ?? 0} calls · {formatPct(features.savings_today_pct)} cut</p>
    </div>
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-4) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Tokens Saved All-Time</p>
      <p class="text-2xl font-black tabular-nums font-mono mt-1" style="color: var(--color-accent);">{formatTokens(features.savings_alltime_tokens)}</p>
      <p class="text-[10px] font-mono" style="color: var(--color-text-muted);">{formatPct(features.savings_alltime_pct)} reduction</p>
    </div>
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-1) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Persona Memories</p>
      <p class="text-2xl font-black tabular-nums font-mono mt-1" style="color: var(--color-text);">{features.persona_memories ?? 0}</p>
      <p class="text-[10px] font-mono" style="color: var(--color-text-muted);">{features.persona_projects ?? 0} projects</p>
    </div>
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-2) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Web Search Engine</p>
      <p class="text-2xl font-black mt-1" style="color: {features.search_engine_active ? 'var(--theme-success)' : 'var(--color-text-muted)'};">
        {features.search_engine_active ? 'ACTIVE' : 'IDLE'}
      </p>
      <p class="text-[10px] font-mono" style="color: var(--color-text-muted);">SearXNG chain</p>
    </div>
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-3) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Gateway (19999)</p>
      <p class="text-2xl font-black mt-1" style="color: {(features.bridges_total ?? 0) > 0 ? 'var(--theme-success)' : 'var(--color-text-muted)'};">ROUTED</p>
      <p class="text-[10px] font-mono" style="color: var(--color-text-muted);">Bridge Router</p>
    </div>
    <div class="metric-card-3d rounded-2xl border p-4" style="border-color: color-mix(in srgb, var(--theme-grad-4) 22%, var(--color-border));">
      <p class="text-[10px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">MCP Servers</p>
      <p class="text-2xl font-black tabular-nums font-mono mt-1" style="color: var(--color-primary);">2</p>
      <p class="text-[10px] font-mono" style="color: var(--color-text-muted);">konoha · aislop</p>
    </div>
  </div>

  <DashboardFeaturePanels {features} {formatTokens} {formatPct} {formatUsd} />
</div>
