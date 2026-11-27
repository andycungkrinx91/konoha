<script lang="ts">
  let { snapshot } = $props();

  const workingCount = $derived(
    snapshot?.summary?.active_live_agents ?? snapshot?.summary?.active_agents ?? 0
  );
</script>

{#if snapshot?.summary}
  <div
    class="glass-card-3d px-4 py-3 flex flex-wrap items-center justify-between gap-4"
    data-testid="activity-summary-counters"
  >
    <span class="sr-only" data-testid="activity-runtime-state">{snapshot.summary.runtime_state}</span>
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-4 w-full">
      <div class="flex items-baseline justify-between sm:justify-start gap-2">
        <span class="text-[11px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Ninjas:</span>
        <span class="text-lg font-black font-mono tabular-nums" style="color: var(--theme-grad-1);">
          <span data-testid="activity-working-count">{workingCount}</span>/{snapshot.summary.total_agents}
        </span>
      </div>
      <div class="flex items-baseline justify-between sm:justify-start gap-2">
        <span class="text-[11px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Weapons:</span>
        <span class="text-lg font-black font-mono tabular-nums" style="color: var(--theme-grad-2);">
          {snapshot.summary.active_tools}/{snapshot.summary.total_tools}
        </span>
      </div>
      <div class="flex items-baseline justify-between sm:justify-start gap-2">
        <span class="text-[11px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Clients:</span>
        <span class="text-lg font-black font-mono tabular-nums" style="color: var(--theme-success);">
          {snapshot.summary.connected_clients}/{snapshot.summary.total_clients}
        </span>
      </div>
      <div class="flex items-baseline justify-between sm:justify-start gap-2">
        <span class="text-[11px] font-bold uppercase tracking-wider" style="color: var(--color-text-muted);">Saved:</span>
        <span class="text-lg font-black font-mono tabular-nums" style="color: var(--theme-grad-4);">
          {(snapshot.summary.recent_tokens_saved || 0).toLocaleString()} tok
        </span>
      </div>
    </div>
  </div>
{/if}
