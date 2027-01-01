<script lang="ts">
  import { onMount } from 'svelte';
  import { getErrorMessage } from '#lib/api.ts';
  import {
    cveApi,
    type WebCveDetail,
    type WebCveIndexerStatusResponse,
    type WebCveSearchHit,
    type WebCveSeverity,
    type WebCveStatusResponse
  } from '#lib/api/cve.ts';
  import { NinjaLoader } from '#lib/shared/ui/index.ts';
  import PageHero from '#lib/shared/ui/PageHero.svelte';
  import CveDetailDrawer from './CveDetailDrawer.svelte';
  import CveIndexerPanel from './CveIndexerPanel.svelte';

  const SEVERITIES: Array<{ value: WebCveSeverity | 'all'; label: string }> = [
    { value: 'all', label: 'All Severities' },
    { value: 'critical', label: 'Critical' },
    { value: 'high', label: 'High' },
    { value: 'medium', label: 'Medium' },
    { value: 'low', label: 'Low' },
    { value: 'none', label: 'None' },
    { value: 'unknown', label: 'Unknown' }
  ];

  const PAGE_SIZE = 20;

  let status = $state<WebCveStatusResponse | null>(null);
  let indexerStatus = $state<WebCveIndexerStatusResponse | null>(null);
  let items = $state<WebCveSearchHit[]>([]);
  let searchMode = $state<'exact' | 'hybrid' | 'fts5' | 'like' | 'empty'>('empty');
  let searchWarnings = $state<string[]>([]);

  let loading = $state(true);
  let searching = $state(false);
  let loadError = $state('');

  let queryText = $state('');
  let severity = $state<WebCveSeverity | 'all'>('all');
  let year = $state('');
  let vendor = $state('');
  let product = $state('');
  let ecosystem = $state('');
  let kevOnly = $state(false);
  let semanticEnabled = $state(false);
  let offset = $state(0);

  let selectedRecord = $state<WebCveDetail | null>(null);
  let detailLoading = $state(false);
  let detailError = $state('');

  const allWarnings = $derived.by(() => {
    const set = new Set<string>([...(status?.warnings || []), ...searchWarnings]);
    return Array.from(set);
  });

  function badgeColorForSeverity(sev: string): string {
    switch (sev) {
      case 'critical':
        return 'color:#dc2626;background:rgba(220,38,38,0.12);border-color:rgba(220,38,38,0.35);';
      case 'high':
        return 'color:#ea580c;background:rgba(234,88,12,0.12);border-color:rgba(234,88,12,0.35);';
      case 'medium':
        return 'color:#d97706;background:rgba(217,119,6,0.12);border-color:rgba(217,119,6,0.35);';
      case 'low':
        return 'color:#0284c7;background:rgba(2,132,199,0.12);border-color:rgba(2,132,199,0.35);';
      default:
        return 'color:var(--am-ink-2);background:rgba(148,163,184,0.14);border-color:var(--color-border);';
    }
  }

  async function loadStatusAndIndexer() {
    try {
      const [st, idx] = await Promise.all([cveApi.status(), cveApi.indexerStatus(false)]);
      status = st;
      indexerStatus = idx;
      loadError = '';
    } catch (err: unknown) {
      loadError = getErrorMessage(err);
    }
  }

  async function runSearch(resetOffset = false) {
    if (resetOffset) offset = 0;
    searching = true;
    try {
      const trimmed = queryText.trim();
      const res = await cveApi.search({
        q: trimmed,
        severity,
        year,
        vendor,
        product,
        ecosystem,
        kev: kevOnly,
        semantic: semanticEnabled,
        limit: PAGE_SIZE,
        offset
      });
      items = res.items;
      searchMode = res.mode;
      searchWarnings = res.warnings || [];
      loadError = '';
    } catch (err: unknown) {
      loadError = getErrorMessage(err);
      items = [];
    } finally {
      searching = false;
      loading = false;
    }
  }

  async function openDetail(cveId: string) {
    detailLoading = true;
    detailError = '';
    selectedRecord = null;
    try {
      const res = await cveApi.getById(cveId);
      if (res.found && res.record) {
        selectedRecord = res.record;
      } else {
        detailError = `CVE record "${cveId}" was not found in the local store.`;
      }
    } catch (err: unknown) {
      detailError = getErrorMessage(err);
    } finally {
      detailLoading = false;
    }
  }

  function clearFilters() {
    queryText = '';
    severity = 'all';
    year = '';
    vendor = '';
    product = '';
    ecosystem = '';
    kevOnly = false;
    semanticEnabled = false;
    offset = 0;
    void runSearch(true);
  }

  async function refreshAll() {
    await loadStatusAndIndexer();
    await runSearch(false);
  }

  function handleSearchSubmit(ev: SubmitEvent) {
    ev.preventDefault();
    void runSearch(true);
  }

  function nextPage() {
    if (items.length < PAGE_SIZE) return;
    offset += PAGE_SIZE;
    void runSearch(false);
  }

  function prevPage() {
    if (offset <= 0) return;
    offset = Math.max(0, offset - PAGE_SIZE);
    void runSearch(false);
  }

  onMount(() => {
    void refreshAll();
  });
</script>

<div class="space-y-6 animate-in fade-in duration-300" data-testid="cve-intelligence-view">
  <PageHero
    title="CVE Intelligence"
    badgeText="SQLite v13 · FTS5 + Hybrid"
    description="Authoritative local vulnerability intelligence across CVE JSON 5.x, NIST NVD, CISA KEV, FIRST EPSS, and OSV.dev — isolated from skills, memory, and vault tables."
  >
    {#snippet stats()}
      {#if status}
        <div class="flex flex-wrap gap-2 text-[11px] font-mono">
          <span class="am-well-pill px-2.5 py-1 font-bold" style="color: var(--am-ink);">
            Canonical: {status.total_records}
          </span>
          <span class="am-well-pill px-2.5 py-1 font-bold" style="color: {status.fts_ready ? '#059669' : '#d97706'};">
            FTS5: {status.fts_ready ? `Ready (${status.fts_count})` : 'Unavailable'}
          </span>
          <span class="am-well-pill px-2.5 py-1 font-bold" style="color: {status.vectorized_cve_count > 0 ? '#059669' : 'var(--am-ink-2)'};">
            Vectors: {status.vectorized_cve_count > 0 ? `${status.vectorized_cve_count} CVEs` : 'FTS-only'}
          </span>
          <span class="am-well-pill px-2.5 py-1 font-bold" style="color: #dc2626;">
            CISA KEV: {status.kev_count}
          </span>
          {#if status.active_indexer_jobs > 0}
            <span class="am-well-pill px-2.5 py-1 font-bold" style="color: var(--theme-focus);">
              Indexing ({status.active_indexer_jobs})
            </span>
          {/if}
        </div>
      {/if}
    {/snippet}
  </PageHero>

  {#if loadError}
    <div class="glass-card-3d p-4 border" style="border-color: rgba(220,38,38,0.35); background: rgba(220,38,38,0.08);">
      <p class="text-sm font-bold" style="color: #dc2626;">CVE Intelligence service unavailable: {loadError}</p>
      <p class="text-xs mt-1" style="color: var(--am-ink-2);">
        Verify the Konoha Web UI server is running or inspect locally via <code>konoha cve status</code>.
      </p>
    </div>
  {/if}

  {#if allWarnings.length > 0}
    <div class="glass-card-3d p-4 space-y-1.5 border" style="border-color: rgba(217,119,6,0.35); background: rgba(217,119,6,0.07);">
      <p class="text-[11px] font-bold uppercase tracking-wider font-mono" style="color: #b45309;">
        Coverage &amp; Freshness Notices
      </p>
      <ul class="space-y-1 text-xs font-mono" style="color: var(--am-ink-2);">
        {#each allWarnings as warn}
          <li>• {warn}</li>
        {/each}
      </ul>
    </div>
  {/if}

  {#if status}
    <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
      {#each ['critical', 'high', 'medium', 'low', 'none', 'unknown'] as lvl}
        <button
          type="button"
          onclick={() => { severity = lvl as WebCveSeverity; void runSearch(true); }}
          class="am-well p-3 text-left cursor-pointer transition-transform hover:-translate-y-0.5 border"
          style="border-color: {severity === lvl ? 'var(--theme-focus)' : 'var(--color-border)'};"
        >
          <p class="text-[10px] font-bold uppercase font-mono" style="color: var(--am-ink-3);">{lvl}</p>
          <p class="font-display text-xl font-extrabold tabular-nums mt-0.5" style="color: var(--am-ink);">
            {status.by_severity[lvl as WebCveSeverity] ?? 0}
          </p>
        </button>
      {/each}
    </div>
  {/if}

  <form onsubmit={handleSearchSubmit} class="glass-card-3d p-5 space-y-3" data-testid="cve-search-form">
    <div class="flex flex-col sm:flex-row gap-2.5">
      <input
        type="text"
        bind:value={queryText}
        placeholder="Search CVE-2026-12345, GHSA-..., package, CWE, or vulnerability description…"
        aria-label="CVE search query"
        class="flex-1 rounded-xl border px-3.5 py-2 text-sm font-mono"
        style="border-color: var(--color-border); background: var(--color-surface); color: var(--am-ink);"
      />
      <button type="submit" disabled={searching} class="btn-3d-primary px-5 py-2 text-xs font-bold cursor-pointer disabled:opacity-50">
        {searching ? 'Searching…' : 'Search'}
      </button>
      <button type="button" onclick={clearFilters} class="btn-3d-secondary px-3.5 py-2 text-xs font-semibold cursor-pointer">
        Reset
      </button>
    </div>

    <div class="grid grid-cols-2 md:grid-cols-5 gap-2.5">
      <select
        bind:value={severity}
        aria-label="Severity filter"
        class="rounded-xl border px-3 py-1.5 text-xs font-mono"
        style="border-color: var(--color-border); background: var(--color-surface); color: var(--am-ink);"
      >
        {#each SEVERITIES as opt}
          <option value={opt.value}>{opt.label}</option>
        {/each}
      </select>
      <input
        type="text"
        bind:value={year}
        placeholder="Year (e.g. 2025)"
        aria-label="Year filter"
        class="rounded-xl border px-3 py-1.5 text-xs font-mono"
        style="border-color: var(--color-border); background: var(--color-surface); color: var(--am-ink);"
      />
      <input
        type="text"
        bind:value={vendor}
        placeholder="Vendor"
        aria-label="Vendor filter"
        class="rounded-xl border px-3 py-1.5 text-xs font-mono"
        style="border-color: var(--color-border); background: var(--color-surface); color: var(--am-ink);"
      />
      <input
        type="text"
        bind:value={product}
        placeholder="Product / Package"
        aria-label="Product filter"
        class="rounded-xl border px-3 py-1.5 text-xs font-mono"
        style="border-color: var(--color-border); background: var(--color-surface); color: var(--am-ink);"
      />
      <input
        type="text"
        bind:value={ecosystem}
        placeholder="Ecosystem (npm, pypi…)"
        aria-label="Ecosystem filter"
        class="rounded-xl border px-3 py-1.5 text-xs font-mono"
        style="border-color: var(--color-border); background: var(--color-surface); color: var(--am-ink);"
      />
    </div>

    <div class="flex flex-wrap items-center justify-between gap-3 text-xs">
      <div class="flex flex-wrap items-center gap-4">
        <label class="inline-flex items-center gap-1.5 cursor-pointer" style="color: var(--am-ink-2);">
          <input type="checkbox" bind:checked={kevOnly} onchange={() => void runSearch(true)} />
          <span>CISA KEV only</span>
        </label>
        <label class="inline-flex items-center gap-1.5 cursor-pointer" style="color: var(--am-ink-2);">
          <input type="checkbox" bind:checked={semanticEnabled} onchange={() => void runSearch(true)} />
          <span>Hybrid semantic vector fusion</span>
        </label>
      </div>
      <span class="font-mono text-[11px]" style="color: var(--am-ink-3);">
        Retrieval mode: <strong style="color: var(--am-ink);">{searchMode}</strong>
      </span>
    </div>
  </form>

  <CveDetailDrawer
    record={selectedRecord}
    loading={detailLoading}
    error={detailError}
    onClose={() => { selectedRecord = null; detailError = ''; }}
  />

  <section class="glass-card-3d p-5 space-y-3" data-testid="cve-results-section">
    <div class="flex items-center justify-between gap-2">
      <h3 class="font-display text-base font-extrabold" style="color: var(--am-ink);">
        Catalogue Results ({items.length})
      </h3>
      <div class="flex items-center gap-2 text-xs font-mono">
        <button
          type="button"
          onclick={prevPage}
          disabled={offset === 0 || searching}
          class="btn-3d-secondary px-2.5 py-1 cursor-pointer disabled:opacity-40"
        >
          Prev
        </button>
        <span style="color: var(--am-ink-3);">Offset {offset}</span>
        <button
          type="button"
          onclick={nextPage}
          disabled={items.length < PAGE_SIZE || searching}
          class="btn-3d-secondary px-2.5 py-1 cursor-pointer disabled:opacity-40"
        >
          Next
        </button>
      </div>
    </div>

    {#if loading}
      <NinjaLoader message="Loading local CVE intelligence catalogue…" />
    {:else if items.length === 0}
      <div class="am-well p-6 text-center space-y-1.5">
        <p class="text-sm font-bold" style="color: var(--am-ink);">
          {(status?.total_records ?? 0) === 0 ? 'Local CVE dataset is empty' : 'No CVE records match your filters'}
        </p>
        <p class="text-xs" style="color: var(--am-ink-2);">
          {(status?.total_records ?? 0) === 0
            ? 'Run Sync Feeds below or execute `konoha cve indexer sync` to populate the isolated local SQLite CVE store.'
            : 'Try widening the severity, year, or vendor filters, or query by exact CVE/GHSA identifier.'}
        </p>
      </div>
    {:else}
      <div class="overflow-x-auto rounded-xl border" style="border-color: var(--color-border);">
        <table class="w-full text-left text-xs">
          <thead class="font-mono text-[10px] uppercase" style="color: var(--am-ink-3); background: rgba(148,163,184,0.08);">
            <tr>
              <th class="px-3 py-2.5">CVE ID</th>
              <th class="px-3 py-2.5">Severity</th>
              <th class="px-3 py-2.5">CVSS / EPSS</th>
              <th class="px-3 py-2.5">Title &amp; Snippet</th>
              <th class="px-3 py-2.5">Source / Match</th>
            </tr>
          </thead>
          <tbody>
            {#each items as hit}
              <tr
                class="border-t hover:bg-black/[0.02] cursor-pointer"
                style="border-color: var(--color-border);"
                onclick={() => void openDetail(hit.record.cve_id)}
              >
                <td class="px-3 py-2.5 font-mono font-bold whitespace-nowrap" style="color: var(--theme-focus);">
                  {hit.record.cve_id}
                  {#if hit.record.kev_listed}
                    <span class="ml-1 text-[9px] px-1.5 py-0.5 rounded-full font-bold" style="color:#b91c1c;background:rgba(185,28,28,0.12);">KEV</span>
                  {/if}
                </td>
                <td class="px-3 py-2.5 whitespace-nowrap">
                  <span
                    class="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border font-mono"
                    style={badgeColorForSeverity(hit.record.severity)}
                  >
                    {hit.record.severity}
                  </span>
                </td>
                <td class="px-3 py-2.5 font-mono whitespace-nowrap" style="color: var(--am-ink-2);">
                  {hit.record.cvss_score !== null ? hit.record.cvss_score.toFixed(1) : 'n/a'}
                  {#if hit.record.epss_score !== null}
                    <span class="text-[10px]" style="color: var(--am-ink-3);"> · {(hit.record.epss_score * 100).toFixed(1)}%</span>
                  {/if}
                </td>
                <td class="px-3 py-2.5 max-w-md">
                  <p class="font-semibold truncate" style="color: var(--am-ink);">{hit.record.title}</p>
                  <p class="text-[11px] truncate" style="color: var(--am-ink-3);">{hit.matched_snippet}</p>
                </td>
                <td class="px-3 py-2.5 font-mono text-[10.5px] whitespace-nowrap" style="color: var(--am-ink-3);">
                  {hit.record.primary_source || 'local'} · {hit.match_mode}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>

  <CveIndexerPanel {indexerStatus} loading={searching} onRefresh={refreshAll} />
</div>
