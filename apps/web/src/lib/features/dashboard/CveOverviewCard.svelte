<script lang="ts">
  import { onMount } from 'svelte';
  import { cveApi, type WebCveStatusResponse } from '#lib/api/cve.ts';

  let status = $state<WebCveStatusResponse | null>(null);
  let unavailable = $state(false);
  let loading = $state(true);

  async function loadCveOverview() {
    try {
      status = await cveApi.status();
      unavailable = false;
    } catch {
      unavailable = true;
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void loadCveOverview();
  });
</script>

<div class="glass-card-3d p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4" data-testid="dashboard-cve-card">
  <div class="space-y-1.5 min-w-0">
    <div class="flex flex-wrap items-center gap-2">
      <h3 class="font-display text-base font-extrabold tracking-tight" style="color: var(--am-ink);">
        CVE Intelligence
      </h3>
      {#if loading}
        <span class="am-well-pill px-2 py-0.5 text-[10px] font-mono" style="color: var(--am-ink-3);">Checking…</span>
      {:else if unavailable}
        <span class="am-well-pill px-2 py-0.5 text-[10px] font-mono" style="color: #d97706;">Unavailable</span>
      {:else if status}
        <span class="am-well-pill px-2 py-0.5 text-[10px] font-mono font-bold" style="color: {status.fts_ready ? '#059669' : '#d97706'};">
          {status.fts_ready ? 'FTS5 Ready' : 'LIKE Fallback'}
        </span>
        <span class="am-well-pill px-2 py-0.5 text-[10px] font-mono" style="color: {status.vectorized_cve_count > 0 ? '#059669' : 'var(--am-ink-3)'};">
          {status.vectorized_cve_count > 0 ? `Vectors: ${status.vectorized_cve_count}` : 'FTS-Only'}
        </span>
      {/if}
    </div>

    {#if unavailable}
      <p class="text-xs" style="color: var(--am-ink-2);">
        Local CVE intelligence status is currently unavailable. Inspect directly via <code>konoha cve status</code>.
      </p>
    {:else if status}
      <div class="flex flex-wrap items-center gap-3 text-xs font-mono" style="color: var(--am-ink-2);">
        <span><strong style="color: var(--am-ink);">{status.total_records}</strong> canonical</span>
        <span style="color: #dc2626;"><strong>{status.by_severity.critical}</strong> critical</span>
        <span style="color: #ea580c;"><strong>{status.by_severity.high}</strong> high</span>
        <span><strong>{status.kev_count}</strong> CISA KEV</span>
      </div>
    {:else}
      <p class="text-xs" style="color: var(--am-ink-3);">Loading isolated SQLite v13 CVE store summary…</p>
    {/if}
  </div>

  <a
    href="/cve"
    class="btn-3d-secondary px-4 py-2 text-xs font-bold whitespace-nowrap shrink-0 text-center"
  >
    Open CVE Intelligence →
  </a>
</div>
