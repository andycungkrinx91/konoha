<script lang="ts">
  import type { WebCveDetail } from '#lib/api/cve.ts';

  let {
    record = null,
    loading = false,
    error = '',
    onClose = () => {}
  }: {
    record?: WebCveDetail | null;
    loading?: boolean;
    error?: string;
    onClose?: () => void;
  } = $props();

  function severityStyle(sev: string): string {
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

  function formatDate(iso: string): string {
    if (!iso) return 'n/a';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return iso;
    return new Date(ts).toISOString().slice(0, 10);
  }
</script>

{#if record || loading || error}
  <aside
    class="glass-card-3d p-5 sm:p-6 space-y-5 border"
    style="border-color: var(--color-border);"
    aria-label="CVE Detail Drawer"
    data-testid="cve-detail-drawer"
  >
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0 space-y-1">
        {#if record}
          <div class="flex flex-wrap items-center gap-2">
            <h3 class="font-display text-lg font-extrabold font-mono" style="color: var(--am-ink);">
              {record.cve_id}
            </h3>
            <span
              class="text-[10.5px] font-bold uppercase px-2 py-0.5 rounded-full border font-mono"
              style={severityStyle(record.severity)}
            >
              {record.severity}
            </span>
            <span class="am-well-pill px-2 py-0.5 text-[10px] font-mono uppercase" style="color: var(--am-ink-2);">
              {record.lifecycle_status}
            </span>
            {#if record.kev_listed}
              <span
                class="text-[10.5px] font-bold uppercase px-2 py-0.5 rounded-full border font-mono"
                style="color:#b91c1c;background:rgba(185,28,28,0.14);border-color:rgba(185,28,28,0.4);"
              >
                CISA KEV
              </span>
            {/if}
          </div>
          <p class="text-sm font-semibold" style="color: var(--am-ink);">{record.title}</p>
        {:else if loading}
          <p class="text-sm font-semibold" style="color: var(--am-ink-2);">Loading CVE record details…</p>
        {:else}
          <p class="text-sm font-semibold text-status-danger">{error}</p>
        {/if}
      </div>
      <button
        type="button"
        onclick={onClose}
        class="btn-3d-secondary px-2.5 py-1 text-xs font-semibold cursor-pointer shrink-0"
      >
        Close
      </button>
    </div>

    {#if record}
      <p class="text-xs leading-relaxed whitespace-pre-wrap" style="color: var(--am-ink-2);">
        {record.description || 'No description provided by upstream authority.'}
      </p>

      <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div class="am-well p-3.5 space-y-1">
          <p class="text-[10px] font-bold uppercase tracking-wider font-mono" style="color: var(--am-ink-3);">CVSS Scoring</p>
          <p class="text-lg font-extrabold tabular-nums" style="color: var(--am-ink);">
            {record.cvss_score !== null ? record.cvss_score.toFixed(1) : 'n/a'}
            <span class="text-xs font-mono font-normal" style="color: var(--am-ink-3);">
              v{record.cvss_version || 'n/a'} · {record.cvss_source || 'unscored'}
            </span>
          </p>
          {#if record.cvss_vector}
            <p class="text-[10px] font-mono break-all" style="color: var(--am-ink-2);">{record.cvss_vector}</p>
          {/if}
        </div>

        <div class="am-well p-3.5 space-y-1">
          <p class="text-[10px] font-bold uppercase tracking-wider font-mono" style="color: var(--am-ink-3);">CISA KEV Status</p>
          <p class="text-sm font-bold" style="color: {record.kev_listed ? '#dc2626' : 'var(--am-ink)'};">
            {record.kev_listed ? 'Actively Exploited (Listed)' : 'Not Listed in KEV'}
          </p>
          {#if record.kev_listed}
            <p class="text-[10.5px] font-mono" style="color: var(--am-ink-2);">
              Added: {formatDate(record.kev_date_added)} · Due: {formatDate(record.kev_due_date)}
            </p>
          {:else}
            <p class="text-[10px]" style="color: var(--am-ink-3);">Absence from KEV does not prove non-exploitation.</p>
          {/if}
        </div>

        <div class="am-well p-3.5 space-y-1">
          <p class="text-[10px] font-bold uppercase tracking-wider font-mono" style="color: var(--am-ink-3);">FIRST EPSS</p>
          <p class="text-lg font-extrabold tabular-nums" style="color: var(--am-ink);">
            {record.epss_score !== null ? `${(record.epss_score * 100).toFixed(2)}%` : 'n/a'}
          </p>
          <p class="text-[10.5px] font-mono" style="color: var(--am-ink-2);">
            Percentile: {record.epss_percentile !== null ? `${(record.epss_percentile * 100).toFixed(1)}%` : 'n/a'} · {formatDate(record.epss_date)}
          </p>
        </div>
      </div>

      <div class="flex flex-wrap gap-2 text-[11px] font-mono">
        <span class="am-well-pill px-2.5 py-1" style="color: var(--am-ink-2);">Published: {formatDate(record.published_at)}</span>
        <span class="am-well-pill px-2.5 py-1" style="color: var(--am-ink-2);">Modified: {formatDate(record.modified_at)}</span>
        <span class="am-well-pill px-2.5 py-1" style="color: var(--am-ink-2);">Primary: {record.primary_source || 'unknown'}</span>
        {#each record.cwe_ids as cwe}
          <span class="am-well-pill px-2.5 py-1 font-semibold" style="color: var(--theme-focus);">{cwe}</span>
        {/each}
        {#each record.aliases as alias}
          <span class="am-well-pill px-2.5 py-1" style="color: var(--am-ink);">{alias}</span>
        {/each}
      </div>

      <div class="space-y-2">
        <h4 class="text-xs font-bold uppercase tracking-wider font-mono" style="color: var(--am-ink-3);">
          Affected Components &amp; Fixed Versions ({record.affected.length})
        </h4>
        {#if record.affected.length === 0}
          <p class="text-xs" style="color: var(--am-ink-3);">No structured affected range entries recorded.</p>
        {:else}
          <div class="overflow-x-auto rounded-xl border" style="border-color: var(--color-border);">
            <table class="w-full text-left text-xs">
              <thead class="font-mono text-[10px] uppercase" style="color: var(--am-ink-3); background: rgba(148,163,184,0.08);">
                <tr>
                  <th class="px-3 py-2">Ecosystem / Vendor</th>
                  <th class="px-3 py-2">Product / Package</th>
                  <th class="px-3 py-2">Affected</th>
                  <th class="px-3 py-2">Fixed</th>
                  <th class="px-3 py-2">Source</th>
                </tr>
              </thead>
              <tbody>
                {#each record.affected as item}
                  <tr class="border-t" style="border-color: var(--color-border);">
                    <td class="px-3 py-2 font-mono" style="color: var(--am-ink-2);">{item.ecosystem || item.vendor || '—'}</td>
                    <td class="px-3 py-2 font-mono font-semibold" style="color: var(--am-ink);">{item.package_name || item.product || item.cpe || '—'}</td>
                    <td class="px-3 py-2 font-mono" style="color: var(--am-ink-2);">{item.version_affected || '—'}</td>
                    <td class="px-3 py-2 font-mono font-semibold" style="color: #059669;">{item.version_fixed || '—'}</td>
                    <td class="px-3 py-2 font-mono text-[10px]" style="color: var(--am-ink-3);">{item.source_name || '—'}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div class="space-y-2">
          <h4 class="text-xs font-bold uppercase tracking-wider font-mono" style="color: var(--am-ink-3);">
            Advisory References ({record.references.length})
          </h4>
          {#if record.references.length === 0}
            <p class="text-xs" style="color: var(--am-ink-3);">No references recorded.</p>
          {:else}
            <ul class="space-y-1.5">
              {#each record.references.slice(0, 12) as ref}
                <li class="text-xs font-mono truncate">
                  <a
                    href={ref.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="underline hover:opacity-80"
                    style="color: var(--theme-link);"
                  >
                    {ref.url}
                  </a>
                  <span class="ml-1.5 text-[10px]" style="color: var(--am-ink-3);">[{ref.ref_type}]</span>
                </li>
              {/each}
            </ul>
          {/if}
        </div>

        <div class="space-y-2">
          <h4 class="text-xs font-bold uppercase tracking-wider font-mono" style="color: var(--am-ink-3);">
            Source Provenance ({record.sources.length})
          </h4>
          {#if record.sources.length === 0}
            <p class="text-xs" style="color: var(--am-ink-3);">No source provenance snapshots recorded.</p>
          {:else}
            <div class="space-y-1.5">
              {#each record.sources as src}
                <div class="am-well px-3 py-2 text-[11px] font-mono flex flex-wrap items-center justify-between gap-2">
                  <span class="font-bold" style="color: var(--am-ink);">{src.source_name} <span style="color: var(--am-ink-3);">v{src.schema_version || '1'}</span></span>
                  <span style="color: var(--am-ink-2);">Retrieved {formatDate(src.retrieved_at)}</span>
                  <span class="text-[10px]" style="color: var(--am-ink-3);">sha256:{src.content_hash.slice(0, 12)}</span>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      </div>

      <p class="text-[11px] font-mono pt-2 border-t" style="border-color: var(--color-border); color: var(--am-ink-3);">
        Evidence only — verify resolved package version, distro backports, and code reachability before declaring an applicability verdict.
      </p>
    {/if}
  </aside>
{/if}
