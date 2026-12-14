<script lang="ts">
  import type { WebVaultAuditDecision, WebVaultAuditEntry } from '#lib/shared/api/vault.ts';
  import { decisionBadgeClass, formatVaultTimestamp, VAULT_KIND_LABELS } from './vaultHelpers.ts';

  interface Props {
    entries: WebVaultAuditEntry[];
    loading?: boolean;
    onRefresh?: () => void;
  }

  let { entries, loading = false, onRefresh }: Props = $props();

  let search = $state('');
  let decisionFilter = $state<'all' | WebVaultAuditDecision>('all');

  const filteredEntries = $derived.by(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (decisionFilter !== 'all' && entry.decision !== decisionFilter) return false;
      if (!q) return true;
      const haystack = [
        entry.credentialName,
        entry.toolName,
        entry.targetHost,
        entry.actorAgent,
        entry.actorClient,
        entry.commandSummary,
        entry.errorSummary
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  });

  const decisionPills: ReadonlyArray<{ id: 'all' | WebVaultAuditDecision; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'allowed', label: 'Allowed' },
    { id: 'denied', label: 'Denied' },
    { id: 'hitl_rejected', label: 'HITL Rejected' },
    { id: 'error', label: 'Error' }
  ];
</script>

<div class="glass-card-3d rounded-2xl border p-5 space-y-4">
  <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
    <div class="flex flex-wrap items-center gap-1.5">
      {#each decisionPills as pill (pill.id)}
        <button
          type="button"
          onclick={() => { decisionFilter = pill.id; }}
          class="px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer border"
          style={decisionFilter === pill.id
            ? 'background: var(--theme-4gradient); color: #ffffff; border-color: transparent;'
            : 'background: var(--am-well-bg); color: var(--am-ink-2); border-color: var(--am-line);'}
        >
          {pill.label}
        </button>
      {/each}
    </div>

    <div class="flex items-center gap-2">
      <label for="vault-audit-search" class="sr-only">Search audit entries</label>
      <input
        id="vault-audit-search"
        type="search"
        bind:value={search}
        placeholder="Filter credential, tool, host, summary…"
        class="px-3 py-1.5 rounded-xl text-xs font-medium border w-full sm:w-64 input-theme"
        style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
      />
      {#if onRefresh}
        <button
          type="button"
          onclick={onRefresh}
          disabled={loading}
          class="btn-3d btn-3d-secondary px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer disabled:opacity-50 shrink-0"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      {/if}
    </div>
  </div>

  {#if filteredEntries.length === 0}
    <div class="py-10 text-center text-xs font-semibold" style="color: var(--am-ink-2);">
      {entries.length === 0 ? 'No vault audit events recorded yet.' : 'No audit events match the current filter.'}
    </div>
  {:else}
    <div class="overflow-x-auto">
      <table class="w-full text-left border-collapse text-xs">
        <thead>
          <tr class="border-b text-[10px] font-mono uppercase tracking-wider" style="border-color: var(--am-line); color: var(--am-ink-3);">
            <th class="py-2.5 pr-3">Time</th>
            <th class="py-2.5 pr-3">Credential</th>
            <th class="py-2.5 pr-3">Tool / Target</th>
            <th class="py-2.5 pr-3">Actor</th>
            <th class="py-2.5 pr-3">Decision</th>
            <th class="py-2.5 pr-3">Exit / Scrubs</th>
            <th class="py-2.5">Redacted Summary</th>
          </tr>
        </thead>
        <tbody class="divide-y" style="border-color: var(--am-line);">
          {#each filteredEntries as entry (entry.id)}
            <tr class="align-top transition-colors hover-bg-muted">
              <td class="py-2.5 pr-3 font-mono whitespace-nowrap" style="color: var(--am-ink-2);">
                {formatVaultTimestamp(entry.timestamp)}
              </td>
              <td class="py-2.5 pr-3 whitespace-nowrap">
                <div class="font-bold" style="color: var(--am-ink);">{entry.credentialName || '—'}</div>
                {#if entry.kind}
                  <div class="text-[10px] font-mono" style="color: var(--am-ink-3);">
                    {VAULT_KIND_LABELS[entry.kind] || entry.kind}
                  </div>
                {/if}
              </td>
              <td class="py-2.5 pr-3 font-mono whitespace-nowrap">
                <span class="font-bold" style="color: var(--am-ink);">{entry.toolName}</span>
                {#if entry.targetHost}
                  <div class="text-[10px]" style="color: var(--am-ink-2);">{entry.targetHost}</div>
                {/if}
              </td>
              <td class="py-2.5 pr-3 whitespace-nowrap" style="color: var(--am-ink-2);">
                <div>{entry.actorAgent || 'agent'}</div>
                {#if entry.actorClient}
                  <div class="text-[10px] font-mono" style="color: var(--am-ink-3);">{entry.actorClient}</div>
                {/if}
              </td>
              <td class="py-2.5 pr-3 whitespace-nowrap">
                <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase {decisionBadgeClass(entry.decision)}">
                  {entry.decision}
                </span>
              </td>
              <td class="py-2.5 pr-3 font-mono whitespace-nowrap" style="color: var(--am-ink-2);">
                <span>exit: {entry.exitCode === null ? '—' : entry.exitCode}</span>
                {#if entry.redactionHits > 0}
                  <div class="text-[10px] font-bold text-status-warning">
                    {entry.redactionHits} scrubbed
                  </div>
                {/if}
              </td>
              <td class="py-2.5 min-w-[14rem] max-w-md">
                {#if entry.commandSummary}
                  <div class="font-mono text-[11px] break-all" style="color: var(--am-ink);">
                    {entry.commandSummary}
                  </div>
                {/if}
                {#if entry.errorSummary}
                  <div class="font-mono text-[11px] text-status-danger break-all mt-0.5">
                    {entry.errorSummary}
                  </div>
                {/if}
                {#if !entry.commandSummary && !entry.errorSummary}
                  <span style="color: var(--am-ink-3);">—</span>
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>
