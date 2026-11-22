<script lang="ts">
  let { snapshot, spiderLegsCount = 8 } = $props();
</script>

{#if snapshot?.summary}
  <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
    <div class="metric-card-3d p-4 rounded-[5px] border" style="border-color: var(--color-border);">
      <p class="text-[10px] font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">Runtime State</p>
      <div class="flex items-center gap-2 mt-1.5">
        <span class="w-2.5 h-2.5 rounded-full {snapshot.summary.runtime_state === 'executing' ? 'animate-ping' : ''}" style="background: {snapshot.summary.runtime_state === 'executing' ? 'var(--theme-success)' : 'var(--theme-grad-1)'};"></span>
        <span class="text-lg font-black uppercase tracking-tight font-mono" style="color: var(--color-text);" data-testid="activity-runtime-state">{snapshot.summary.runtime_state}</span>
      </div>
      <p class="text-[11px] mt-1 font-medium" style="color: var(--color-text-muted);">Seq #{snapshot.seq}</p>
    </div>
    {#each [
      { label: 'Active Agents', val: snapshot.summary.active_agents, max: snapshot.summary.total_agents, sub: 'Ninja Specialists', color: 'var(--theme-grad-1)' },
      { label: 'Active MCP Tools', val: snapshot.summary.active_tools, max: snapshot.summary.total_tools, sub: `${snapshot.summary.recent_calls_count} recent calls`, color: 'var(--theme-grad-2)' },
      { label: 'Connected Harnesses', val: snapshot.summary.connected_clients, max: snapshot.summary.total_clients, sub: 'Global MCP synced', color: 'var(--theme-success)' },
      { label: 'Spider Filaments', val: spiderLegsCount, max: 'legs', sub: `${snapshot.summary.active_edges} active vectors`, color: 'var(--theme-grad-3)' },
      { label: 'Window Token Savings', val: (snapshot.summary.recent_tokens_saved || 0).toLocaleString(), max: null, sub: 'Bounded MCP reads', color: 'var(--theme-grad-4)' }
    ] as card}
      <div class="metric-card-3d p-4 rounded-[5px] border" style="border-color: var(--color-border);">
        <p class="text-[10px] font-bold uppercase tracking-widest" style="color: var(--color-text-muted);">{card.label}</p>
        <p class="text-2xl font-black font-mono mt-1 tabular-nums" style="color: {card.color};">
          {card.val}{#if card.max !== null}<span class="text-xs font-semibold" style="color: var(--color-text-muted);"> {card.max === 'legs' ? 'legs' : `/ ${card.max}`}</span>{/if}
        </p>
        <p class="text-[11px] mt-1 font-medium" style="color: var(--color-text-muted);">{card.sub}</p>
      </div>
    {/each}
  </div>
{/if}
