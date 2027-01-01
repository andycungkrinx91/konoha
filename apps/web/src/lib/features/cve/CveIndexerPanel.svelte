<script lang="ts">
  import { getErrorMessage } from '#lib/api.ts';
  import {
    cveApi,
    type WebCveIndexerActionResponse,
    type WebCveIndexerStatusResponse,
    type WebCveSource
  } from '#lib/api/cve.ts';
  import { confirm } from '#lib/state/dialog.svelte.ts';
  import { toast } from '#lib/state/toast.svelte.ts';

  let {
    indexerStatus = null,
    loading = false,
    onRefresh = async () => {}
  }: {
    indexerStatus?: WebCveIndexerStatusResponse | null;
    loading?: boolean;
    onRefresh?: () => Promise<void>;
  } = $props();

  let busyAction = $state<'sync' | 'rebuild' | 'retry' | null>(null);
  let selectedSource = $state<WebCveSource | 'all'>('all');
  let rebuildWithVectors = $state(false);
  let lastResult = $state<WebCveIndexerActionResponse | null>(null);
  let lastError = $state('');

  const SOURCE_OPTIONS: Array<{ value: WebCveSource | 'all'; label: string }> = [
    { value: 'all', label: 'All 5 Authoritative Sources' },
    { value: 'cve_v5', label: 'CVE JSON 5.x (MITRE)' },
    { value: 'nvd', label: 'NIST NVD API 2.0' },
    { value: 'cisa_kev', label: 'CISA KEV Catalog' },
    { value: 'first_epss', label: 'FIRST EPSS' },
    { value: 'osv', label: 'OSV.dev Ecosystem' }
  ];

  async function runSync() {
    const approved = await confirm({
      title: 'Synchronize Authoritative CVE Feeds',
      message: `Fetch incremental updates from "${selectedSource}" into the isolated local SQLite v13 CVE tables? Existing skills, memory, and vault data are untouched.`,
      confirmText: 'Start Sync',
      variant: 'info'
    });
    if (!approved) return;

    busyAction = 'sync';
    lastError = '';
    try {
      const res = await cveApi.triggerSync({ source: selectedSource, max_pages: 5 });
      lastResult = res;
      if (res.ok) {
        toast.success(`CVE sync completed (${res.total_ingested ?? 0} records ingested).`);
      } else {
        toast.info(`CVE sync finished with partial results (${res.total_ingested ?? 0} ingested).`);
      }
      await onRefresh();
    } catch (err: unknown) {
      lastError = getErrorMessage(err);
      toast.error(`CVE sync failed: ${lastError}`);
    } finally {
      busyAction = null;
    }
  }

  async function runRebuild() {
    const approved = await confirm({
      title: 'Rebuild Derived CVE Indexes',
      message: rebuildWithVectors
        ? 'Rebuild derived cve_chunks, cve_fts, and semantic vector embeddings from canonical CVE rows? Canonical CVE records and unrelated FTS/vector tables are NEVER deleted.'
        : 'Rebuild derived cve_chunks and cve_fts from canonical CVE rows? Canonical CVE records and unrelated tables remain untouched.',
      confirmText: 'Rebuild Derived Indexes',
      variant: 'warning'
    });
    if (!approved) return;

    busyAction = 'rebuild';
    lastError = '';
    try {
      const res = await cveApi.triggerRebuild({ vectors: rebuildWithVectors });
      lastResult = res;
      if (res.ok) {
        toast.success(`Rebuilt derived CVE indexes (FTS: ${res.fts_rebuilt ?? 0}, vectors: ${res.processed ?? 0}).`);
      } else {
        toast.error(res.error || 'CVE index rebuild finished with errors.');
      }
      await onRefresh();
    } catch (err: unknown) {
      lastError = getErrorMessage(err);
      toast.error(`CVE rebuild failed: ${lastError}`);
    } finally {
      busyAction = null;
    }
  }

  async function runRetry() {
    const approved = await confirm({
      title: 'Retry Failed CVE Indexer Job',
      message: 'Resume the most recent failed or partial CVE embedding job from its saved batch checkpoint?',
      confirmText: 'Retry Failed Job',
      variant: 'info'
    });
    if (!approved) return;

    busyAction = 'retry';
    lastError = '';
    try {
      const res = await cveApi.triggerRetry({});
      lastResult = res;
      if (res.ok) {
        toast.success(`Indexer retry completed (${res.processed ?? 0} chunks processed).`);
      } else {
        toast.error(res.error || 'Retry finished with errors.');
      }
      await onRefresh();
    } catch (err: unknown) {
      lastError = getErrorMessage(err);
      toast.error(`Indexer retry failed: ${lastError}`);
    } finally {
      busyAction = null;
    }
  }
</script>

<section class="glass-card-3d p-5 sm:p-6 space-y-4" data-testid="cve-indexer-panel">
  <div class="flex flex-wrap items-center justify-between gap-3">
    <div>
      <h3 class="font-display text-base font-extrabold" style="color: var(--am-ink);">
        Operator Sync &amp; Indexer Controls
      </h3>
      <p class="text-xs" style="color: var(--am-ink-2);">
        Isolated from skills, memory, and code-intel indexes. All mutations require confirmation and enforce single-job locking.
      </p>
    </div>
    <button
      type="button"
      onclick={onRefresh}
      disabled={loading || busyAction !== null}
      class="btn-3d-secondary px-3 py-1.5 text-xs font-semibold cursor-pointer disabled:opacity-50"
    >
      {loading ? 'Refreshing…' : 'Refresh Diagnostics'}
    </button>
  </div>

  {#if indexerStatus}
    <div class="grid grid-cols-1 md:grid-cols-4 gap-3">
      <div class="am-well p-3">
        <p class="text-[10px] font-mono uppercase" style="color: var(--am-ink-3);">Provider Selected</p>
        <p class="text-sm font-extrabold font-mono mt-0.5" style="color: var(--theme-focus);">
          {indexerStatus.provider_selected || 'cpu'}
        </p>
        <p class="text-[10px] font-mono mt-0.5" style="color: var(--am-ink-3);">
          {indexerStatus.fallback_reason || 'No fallback triggered'}
        </p>
      </div>
      <div class="am-well p-3">
        <p class="text-[10px] font-mono uppercase" style="color: var(--am-ink-3);">Canonical Records</p>
        <p class="text-sm font-extrabold tabular-nums mt-0.5" style="color: var(--am-ink);">
          {indexerStatus.canonical_count}
        </p>
        <p class="text-[10px] font-mono mt-0.5" style="color: var(--am-ink-3);">
          {indexerStatus.chunk_count} derived chunks
        </p>
      </div>
      <div class="am-well p-3">
        <p class="text-[10px] font-mono uppercase" style="color: var(--am-ink-3);">FTS5 Readiness</p>
        <p class="text-sm font-extrabold font-mono mt-0.5" style="color: {indexerStatus.fts_ready ? '#059669' : '#d97706'};">
          {indexerStatus.fts_ready ? 'READY' : 'LIKE FALLBACK'}
        </p>
        <p class="text-[10px] font-mono mt-0.5" style="color: var(--am-ink-3);">Isolated `cve_fts` table</p>
      </div>
      <div class="am-well p-3">
        <p class="text-[10px] font-mono uppercase" style="color: var(--am-ink-3);">Semantic Vectors</p>
        <p class="text-sm font-extrabold font-mono mt-0.5" style="color: {indexerStatus.vector_ready ? '#059669' : 'var(--am-ink-2)'};">
          {indexerStatus.vector_ready ? 'VECTOR READY' : (indexerStatus.model_ready ? 'NOT BUILT' : 'FTS-ONLY')}
        </p>
        <p class="text-[10px] font-mono mt-0.5" style="color: var(--am-ink-3);">
          {indexerStatus.vectorized_count}/{indexerStatus.chunk_count} chunks · active jobs: {indexerStatus.active_jobs}
        </p>
      </div>
    </div>
  {/if}

  <div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
    <div class="am-well p-4 space-y-2.5">
      <p class="text-xs font-bold" style="color: var(--am-ink);">1. Sync Authoritative Feeds</p>
      <select
        bind:value={selectedSource}
        aria-label="CVE sync source"
        class="w-full rounded-xl border px-3 py-1.5 text-xs font-mono"
        style="border-color: var(--color-border); background: var(--color-surface); color: var(--am-ink);"
      >
        {#each SOURCE_OPTIONS as opt}
          <option value={opt.value}>{opt.label}</option>
        {/each}
      </select>
      <button
        type="button"
        onclick={runSync}
        disabled={busyAction !== null || (indexerStatus?.active_jobs ?? 0) > 0}
        class="btn-3d-primary w-full px-3 py-2 text-xs font-bold cursor-pointer disabled:opacity-50"
      >
        {busyAction === 'sync' ? 'Syncing…' : 'Sync Feeds'}
      </button>
    </div>

    <div class="am-well p-4 space-y-2.5">
      <p class="text-xs font-bold" style="color: var(--am-ink);">2. Rebuild Derived Indexes</p>
      <label class="flex items-center gap-2 text-xs cursor-pointer" style="color: var(--am-ink-2);">
        <input type="checkbox" bind:checked={rebuildWithVectors} />
        <span>Also regenerate semantic vectors</span>
      </label>
      <button
        type="button"
        onclick={runRebuild}
        disabled={busyAction !== null || (indexerStatus?.active_jobs ?? 0) > 0}
        class="btn-3d-secondary w-full px-3 py-2 text-xs font-bold cursor-pointer disabled:opacity-50"
      >
        {busyAction === 'rebuild' ? 'Rebuilding…' : 'Rebuild Derived Indexes'}
      </button>
    </div>

    <div class="am-well p-4 space-y-2.5">
      <p class="text-xs font-bold" style="color: var(--am-ink);">3. Retry Failed Indexer Jobs</p>
      <p class="text-[11px]" style="color: var(--am-ink-3);">
        Failed/partial jobs recorded: <strong style="color: var(--am-ink);">{indexerStatus?.failed_jobs?.length ?? 0}</strong>
      </p>
      <button
        type="button"
        onclick={runRetry}
        disabled={busyAction !== null || (indexerStatus?.active_jobs ?? 0) > 0}
        class="btn-3d-secondary w-full px-3 py-2 text-xs font-bold cursor-pointer disabled:opacity-50"
      >
        {busyAction === 'retry' ? 'Retrying…' : 'Retry Failed Job'}
      </button>
    </div>
  </div>

  {#if lastError}
    <div class="rounded-xl border p-3 text-xs space-y-1" style="border-color: rgba(220,38,38,0.35); background: rgba(220,38,38,0.08); color: #dc2626;">
      <p class="font-bold">Last operation error: {lastError}</p>
      <p class="font-mono text-[11px]">
        Recovery: run <code>konoha cve indexer doctor</code> to verify provider/model readiness, or retry with FTS5-only rebuild (<code>konoha cve indexer rebuild</code>).
      </p>
    </div>
  {/if}

  {#if lastResult}
    <div class="am-well p-3 text-xs font-mono space-y-1" style="color: var(--am-ink-2);">
      <p class="font-bold" style="color: var(--am-ink);">
        Last Action ({lastResult.action}): {lastResult.ok ? 'OK' : 'DEGRADED'} · status={lastResult.status || 'done'}
      </p>
      {#if lastResult.action === 'sync'}
        <p>Ingested: {lastResult.total_ingested ?? 0} · Skipped malformed: {lastResult.skipped_malformed ?? 0}</p>
      {:else}
        <p>
          Job: {lastResult.job_id || 'n/a'} · FTS rebuilt: {lastResult.fts_rebuilt ?? 0} · Vectors processed: {lastResult.processed ?? 0} · Failed: {lastResult.failed ?? 0}
        </p>
      {/if}
    </div>
  {/if}

  {#if indexerStatus && indexerStatus.recent_jobs.length > 0}
    <div class="space-y-1.5">
      <p class="text-[11px] font-bold uppercase tracking-wider font-mono" style="color: var(--am-ink-3);">
        Recent Indexer Jobs
      </p>
      <div class="space-y-1">
        {#each indexerStatus.recent_jobs.slice(0, 5) as job}
          <div class="am-well px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
            <span style="color: var(--am-ink);">{job.job_type} [{job.level_filter}] · {job.status}</span>
            <span style="color: var(--am-ink-2);">proc={job.processed_count} fail={job.failed_count} ({job.provider_selected || 'n/a'})</span>
            {#if job.error_summary}
              <span class="truncate max-w-md" style="color: #dc2626;">{job.error_summary}</span>
            {/if}
          </div>
        {/each}
      </div>
    </div>
  {/if}
</section>
