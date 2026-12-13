<script lang="ts">
  import { onMount } from 'svelte';
  import { getErrorMessage } from '#lib/api.ts';
  import {
    vaultApi,
    type WebVaultAuditEntry,
    type WebVaultCredentialKind,
    type WebVaultCredentialMeta,
    type VaultPendingHitl,
    type VaultStatusResponse
  } from '#lib/shared/api/vault.ts';
  import { confirm } from '#lib/state/dialog.svelte.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import PageHero from '#lib/shared/ui/PageHero.svelte';
  import NinjaLoader from '#lib/shared/ui/NinjaLoader.svelte';
  import VaultAuditTable from './VaultAuditTable.svelte';
  import VaultCredentialForm from './VaultCredentialForm.svelte';
  import VaultDetailDrawer from './VaultDetailDrawer.svelte';
  import {
    approvalBadgeClass,
    formatCountdownSeconds,
    formatVaultTimestamp,
    VAULT_APPROVAL_LABELS,
    VAULT_KEY_MODE_LABELS,
    VAULT_KIND_LABELS,
    VAULT_KIND_OPTIONS
  } from './vaultHelpers.ts';

  type VaultTab = 'credentials' | 'audit' | 'hitl';

  let status = $state<VaultStatusResponse | null>(null);
  let credentials = $state<WebVaultCredentialMeta[]>([]);
  let auditEntries = $state<WebVaultAuditEntry[]>([]);
  let pendingHitl = $state<VaultPendingHitl[]>([]);

  let loading = $state(true);
  let auditLoading = $state(false);
  let pageError = $state('');

  let activeTab = $state<VaultTab>('credentials');
  let kindFilter = $state<'all' | WebVaultCredentialKind>('all');
  let searchQuery = $state('');

  let showFormModal = $state(false);
  let formInitialTab = $state<'create' | 'import'>('create');
  let selectedCredentialName = $state<string | null>(null);

  let showUnlockModal = $state(false);
  let unlockPassphrase = $state('');
  let unlockTtlMinutes = $state(30);
  let unlockInitialize = $state(false);
  let unlockBusy = $state(false);
  let unlockError = $state('');
  let nowMs = $state(Date.now());

  const filteredCredentials = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    return credentials.filter((cred) => {
      if (kindFilter !== 'all' && cred.kind !== kindFilter) return false;
      if (!q) return true;
      const haystack = [
        cred.name,
        cred.kind,
        cred.description,
        ...cred.allowedHosts,
        ...cred.allowedTools
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  });

  async function loadAudit() {
    auditLoading = true;
    try {
      const res = await vaultApi.listAudit({ limit: 100 });
      auditEntries = Array.isArray(res?.entries) ? res.entries : [];
    } catch (err: unknown) {
      toast.error('Failed to load vault audit log: ' + getErrorMessage(err));
    } finally {
      auditLoading = false;
    }
  }

  async function loadAll() {
    loading = true;
    pageError = '';
    try {
      const [statusRes, credsRes, hitlRes, auditRes] = await Promise.all([
        vaultApi.getStatus(),
        vaultApi.listCredentials(),
        vaultApi.listPendingHitl(),
        vaultApi.listAudit({ limit: 100 })
      ]);
      status = statusRes;
      credentials = Array.isArray(credsRes?.credentials) ? credsRes.credentials : [];
      pendingHitl = Array.isArray(hitlRes?.pending) ? hitlRes.pending : [];
      auditEntries = Array.isArray(auditRes?.entries) ? auditRes.entries : [];
    } catch (err: unknown) {
      pageError = getErrorMessage(err);
    } finally {
      loading = false;
    }
  }

  function openCreateModal(tab: 'create' | 'import') {
    formInitialTab = tab;
    showFormModal = true;
  }

  function closeUnlockModal() {
    unlockPassphrase = '';
    unlockError = '';
    unlockInitialize = false;
    showUnlockModal = false;
  }

  async function handleUnlockSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (unlockBusy || !unlockPassphrase) return;
    unlockBusy = true;
    unlockError = '';
    const wasInitializing = unlockInitialize;
    try {
      const ttlMs = Math.max(1, Number(unlockTtlMinutes) || 30) * 60 * 1000;
      const res = await vaultApi.unlock({
        passphrase: unlockPassphrase,
        ttlMs,
        initialize: wasInitializing
      });
      status = res.status;
      closeUnlockModal();
      toast.success(wasInitializing ? 'Passphrase mode initialized and vault unlocked.' : 'Vault unlocked.');
      await loadAll();
    } catch (err: unknown) {
      unlockError = getErrorMessage(err);
    } finally {
      unlockPassphrase = '';
      unlockBusy = false;
    }
  }

  async function handleLockVault() {
    try {
      const res = await vaultApi.lock();
      status = res.status;
      toast.info('Vault locked — RAM master key zeroed.');
    } catch (err: unknown) {
      toast.error('Failed to lock vault: ' + getErrorMessage(err));
    }
  }

  async function handleDeleteCredential(cred: WebVaultCredentialMeta) {
    const confirmed = await confirm({
      title: `Delete "${cred.name}"?`,
      message: `Permanently delete encrypted credential "${cred.name}" and its tool policies?`,
      confirmText: 'Delete',
      variant: 'danger'
    });
    if (!confirmed) return;
    try {
      await vaultApi.deleteCredential(cred.name);
      toast.success(`Credential "${cred.name}" deleted.`);
      if (selectedCredentialName === cred.name) selectedCredentialName = null;
      await loadAll();
    } catch (err: unknown) {
      toast.error('Delete failed: ' + getErrorMessage(err));
    }
  }

  async function handleHitlDecision(item: VaultPendingHitl, decision: 'approved' | 'rejected') {
    try {
      await vaultApi.decideHitl(item.id, decision);
      pendingHitl = pendingHitl.filter((entry) => entry.id !== item.id);
      toast.success(
        decision === 'approved'
          ? `Approved "${item.credentialName}" (${item.tool}).`
          : `Denied "${item.credentialName}" (${item.tool}).`
      );
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('konoha:vault-hitl-resolved', { detail: { id: item.id, decision } }));
      }
      await loadAll();
    } catch (err: unknown) {
      toast.error(`Decision failed: ${getErrorMessage(err)}`);
    }
  }

  onMount(() => {
    loadAll();
    const onVaultEvent = () => { loadAll(); };
    window.addEventListener('konoha:vault-updated', onVaultEvent);
    window.addEventListener('konoha:vault-hitl-pending', onVaultEvent);
    window.addEventListener('konoha:vault-hitl-resolved', onVaultEvent);
    return () => {
      window.removeEventListener('konoha:vault-updated', onVaultEvent);
      window.removeEventListener('konoha:vault-hitl-pending', onVaultEvent);
      window.removeEventListener('konoha:vault-hitl-resolved', onVaultEvent);
    };
  });

  $effect(() => {
    if (pendingHitl.length === 0) return;
    nowMs = Date.now();
    const timer = setInterval(() => { nowMs = Date.now(); }, 1000);
    return () => clearInterval(timer);
  });
</script>

<div class="space-y-5" data-testid="vault-page">
  {#snippet heroBadgeIcon()}
    <svg class="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
      <path stroke-linecap="round" stroke-linejoin="round" d="M12 3l7 4v5c0 5-3.5 8.5-7 9-3.5-.5-7-4-7-9V7l7-4zm0 8a1.5 1.5 0 00-1.5 1.5v2a1.5 1.5 0 003 0v-2A1.5 1.5 0 0012 11z" />
    </svg>
  {/snippet}

  {#snippet heroActions()}
    <button
      type="button"
      onclick={() => openCreateModal('import')}
      data-testid="vault-import-btn"
      class="btn-3d btn-3d-secondary inline-flex items-center gap-2 px-4 py-2.5 rounded-[3px] font-bold text-xs cursor-pointer"
    >
      <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5m0 0l5-5m-5 5V4" />
      </svg>
      <span>Import</span>
    </button>

    <button
      type="button"
      onclick={() => openCreateModal('create')}
      data-testid="vault-add-btn"
      class="btn-3d btn-3d-primary inline-flex items-center gap-2 px-5 py-2.5 rounded-[3px] font-bold text-xs text-white cursor-pointer"
    >
      <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
        <path stroke-linecap="round" stroke-linejoin="round" d="M12 4v16m8-8H4" />
      </svg>
      <span>Add Credential</span>
    </button>
  {/snippet}

  <PageHero
    title="Credentials Vault"
    badgeText="Zero-Exposure Secrets Broker"
    badgeIcon={heroBadgeIcon}
    description="Store SSH keys, AK/SK pairs, API tokens, and kubeconfigs sealed with AES-256-GCM AAD. Agents run scoped commands via broker aliases and never see raw secrets."
    actions={heroActions}
  />

  {#if status}
    <div class="glass-card-3d rounded-2xl border p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
      <div class="flex flex-wrap items-center gap-3">
        <span
          data-testid="vault-lock-pill"
          class="px-3 py-1 rounded-full text-xs font-mono font-bold uppercase {status.locked ? 'badge-status badge-status-warning' : 'badge-status badge-status-success'}"
        >
          {status.locked ? 'Locked' : 'Unlocked'}
        </span>
        <span class="am-well-pill px-3 py-1 text-xs font-mono font-semibold" style="color: var(--am-ink-2);">
          {VAULT_KEY_MODE_LABELS[status.mode] || status.mode}
        </span>
        <span class="text-xs font-mono font-bold" style="color: var(--am-ink-2);">
          {status.credentialsCount} credentials · {status.auditCount} audit events
        </span>
        {#if status.expiresAt && !status.locked}
          <span class="text-[11px] font-mono" style="color: var(--am-ink-3);">
            Auto-locks: {formatVaultTimestamp(status.expiresAt)}
          </span>
        {/if}
      </div>

      <div class="flex items-center gap-2 shrink-0">
        {#if status.locked}
          <button
            type="button"
            onclick={() => { unlockInitialize = !status?.initialized; showUnlockModal = true; }}
            data-testid="vault-unlock-open-btn"
            class="btn-3d btn-3d-primary px-4 py-1.5 rounded-xl text-xs font-bold text-white cursor-pointer"
          >
            Unlock Vault
          </button>
        {:else if status.mode === 'passphrase'}
          <button
            type="button"
            onclick={handleLockVault}
            data-testid="vault-lock-btn"
            class="btn-3d btn-3d-secondary px-4 py-1.5 rounded-xl text-xs font-bold text-status-warning cursor-pointer"
          >
            Lock Now
          </button>
        {:else}
          <button
            type="button"
            onclick={() => { unlockInitialize = true; showUnlockModal = true; }}
            class="btn-3d btn-3d-secondary px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer"
          >
            Enable Passphrase Lock
          </button>
        {/if}
      </div>
    </div>
  {/if}

  {#if pageError}
    <div role="alert" class="p-4 rounded-2xl border badge-status badge-status-danger text-xs font-bold flex items-center justify-between gap-3">
      <span>{pageError}</span>
      <button type="button" onclick={loadAll} class="underline cursor-pointer">Retry</button>
    </div>
  {/if}

  <div class="flex flex-wrap items-center gap-2 border-b pb-2" style="border-color: var(--am-line);">
    <button
      type="button"
      onclick={() => { activeTab = 'credentials'; }}
      data-testid="vault-tab-credentials"
      class="px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer"
      style={activeTab === 'credentials'
        ? 'background: var(--theme-4gradient); color: #ffffff;'
        : 'background: var(--am-well-bg); color: var(--am-ink-2);'}
    >
      Credentials ({credentials.length})
    </button>
    <button
      type="button"
      onclick={() => { activeTab = 'audit'; }}
      data-testid="vault-tab-audit"
      class="px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer"
      style={activeTab === 'audit'
        ? 'background: var(--theme-4gradient); color: #ffffff;'
        : 'background: var(--am-well-bg); color: var(--am-ink-2);'}
    >
      Audit Log ({auditEntries.length})
    </button>
    <button
      type="button"
      onclick={() => { activeTab = 'hitl'; }}
      data-testid="vault-tab-hitl"
      class="px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-2"
      style={activeTab === 'hitl'
        ? 'background: var(--theme-4gradient); color: #ffffff;'
        : 'background: var(--am-well-bg); color: var(--am-ink-2);'}
    >
      <span>Pending Approvals</span>
      {#if pendingHitl.length > 0}
        <span class="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-extrabold badge-status badge-status-warning">
          {pendingHitl.length}
        </span>
      {/if}
    </button>
  </div>

  {#if loading}
    <NinjaLoader message="Loading encrypted credentials vault…" />
  {:else if activeTab === 'credentials'}
    <div class="glass-card-3d rounded-2xl border p-5 space-y-4">
      <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onclick={() => { kindFilter = 'all'; }}
            class="px-3 py-1.5 rounded-xl text-[11px] font-bold border transition-all cursor-pointer"
            style={kindFilter === 'all'
              ? 'background: var(--theme-4gradient); color: #ffffff; border-color: transparent;'
              : 'background: var(--am-well-bg); color: var(--am-ink-2); border-color: var(--am-line);'}
          >
            All
          </button>
          {#each VAULT_KIND_OPTIONS as opt (opt.id)}
            <button
              type="button"
              onclick={() => { kindFilter = opt.id; }}
              class="px-3 py-1.5 rounded-xl text-[11px] font-bold border transition-all cursor-pointer"
              style={kindFilter === opt.id
                ? 'background: var(--theme-4gradient); color: #ffffff; border-color: transparent;'
                : 'background: var(--am-well-bg); color: var(--am-ink-2); border-color: var(--am-line);'}
            >
              {opt.label}
            </button>
          {/each}
        </div>

        <div class="w-full lg:w-64">
          <label for="vault-search-input" class="sr-only">Search credentials</label>
          <input
            id="vault-search-input"
            type="search"
            bind:value={searchQuery}
            placeholder="Search alias, host, tool…"
            class="w-full px-3 py-1.5 rounded-xl text-xs font-medium border input-theme"
            style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
          />
        </div>
      </div>

      {#if filteredCredentials.length === 0}
        <div class="py-12 text-center space-y-2">
          <p class="text-sm font-extrabold" style="color: var(--am-ink);">
            {credentials.length === 0 ? 'No credentials stored yet' : 'No credentials match your filter'}
          </p>
          <p class="text-xs font-medium" style="color: var(--am-ink-2);">
            Add or import an SSH key, AK/SK pair, API key, or kubeconfig to let agents execute safely without secret exposure.
          </p>
        </div>
      {:else}
        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse text-xs" data-testid="vault-credentials-table">
            <thead>
              <tr class="border-b text-[10px] font-mono uppercase tracking-wider" style="border-color: var(--am-line); color: var(--am-ink-3);">
                <th class="py-2.5 pr-3">Alias</th>
                <th class="py-2.5 pr-3">Kind</th>
                <th class="py-2.5 pr-3">Allowed Hosts</th>
                <th class="py-2.5 pr-3">Allowed Tools</th>
                <th class="py-2.5 pr-3">Approval</th>
                <th class="py-2.5 pr-3">Last Used</th>
                <th class="py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody class="divide-y" style="border-color: var(--am-line);">
              {#each filteredCredentials as cred (cred.id)}
                <tr class="align-middle transition-colors hover-bg-muted">
                  <td class="py-3 pr-3">
                    <div class="font-mono font-extrabold" style="color: var(--am-ink);">{cred.name}</div>
                    {#if cred.description}
                      <div class="text-[11px] truncate max-w-[14rem]" style="color: var(--am-ink-2);">{cred.description}</div>
                    {/if}
                  </td>
                  <td class="py-3 pr-3 whitespace-nowrap">
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold badge-status badge-status-info">
                      {VAULT_KIND_LABELS[cred.kind] || cred.kind}
                    </span>
                  </td>
                  <td class="py-3 pr-3">
                    <div class="flex flex-wrap gap-1 max-w-[14rem]">
                      {#if cred.allowedHosts.length === 0}
                        <span class="text-[11px]" style="color: var(--am-ink-3);">Any</span>
                      {:else}
                        {#each cred.allowedHosts as host (host)}
                          <span class="px-2 py-0.5 rounded-md text-[10px] font-mono border" style="background: var(--am-well-bg); border-color: var(--am-line); color: var(--am-ink-2);">
                            {host}
                          </span>
                        {/each}
                      {/if}
                    </div>
                  </td>
                  <td class="py-3 pr-3">
                    <div class="flex flex-wrap gap-1 max-w-[14rem]">
                      {#if cred.allowedTools.length === 0}
                        <span class="text-[11px]" style="color: var(--am-ink-3);">Any</span>
                      {:else}
                        {#each cred.allowedTools as tool (tool)}
                          <span class="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold border" style="background: var(--am-well-bg); border-color: var(--am-line); color: var(--am-ink);">
                            {tool}
                          </span>
                        {/each}
                      {/if}
                    </div>
                  </td>
                  <td class="py-3 pr-3 whitespace-nowrap">
                    <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold {approvalBadgeClass(cred.approvalMode)}">
                      {VAULT_APPROVAL_LABELS[cred.approvalMode]}
                    </span>
                  </td>
                  <td class="py-3 pr-3 font-mono whitespace-nowrap" style="color: var(--am-ink-2);">
                    {formatVaultTimestamp(cred.lastUsedAt)}
                  </td>
                  <td class="py-3 text-right whitespace-nowrap space-x-1.5">
                    <button
                      type="button"
                      onclick={() => { selectedCredentialName = cred.name; }}
                      data-testid="vault-manage-{cred.name}"
                      class="btn-3d btn-3d-secondary px-3 py-1 rounded-lg text-[11px] font-bold cursor-pointer"
                    >
                      Manage
                    </button>
                    <button
                      type="button"
                      onclick={() => handleDeleteCredential(cred)}
                      data-testid="vault-delete-{cred.name}"
                      class="btn-3d btn-3d-secondary px-2.5 py-1 rounded-lg text-[11px] font-bold text-status-danger cursor-pointer"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </div>
  {:else if activeTab === 'audit'}
    <VaultAuditTable entries={auditEntries} loading={auditLoading} onRefresh={loadAudit} />
  {:else}
    <div class="glass-card-3d rounded-2xl border p-5 space-y-3">
      {#if pendingHitl.length === 0}
        <div class="py-10 text-center text-xs font-semibold" style="color: var(--am-ink-2);">
          No pending human-in-the-loop vault approvals.
        </div>
      {:else}
        {#each pendingHitl as item (item.id)}
          <div class="rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4" style="background: var(--am-well-bg); border-color: var(--am-line-strong);">
            <div class="min-w-0 space-y-1">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="font-mono font-extrabold text-sm">{item.credentialName}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold badge-status badge-status-warning">
                  {item.tool}
                </span>
                <span class="text-[11px] font-mono" style="color: var(--am-ink-2);">
                  Expires in {formatCountdownSeconds(item.expiresAt, nowMs)}
                </span>
              </div>
              {#if item.targetHost}
                <div class="text-xs font-mono" style="color: var(--am-ink-2);">Target: {item.targetHost}</div>
              {/if}
              {#if item.commandSummary}
                <pre class="text-[11px] font-mono px-2.5 py-1.5 rounded-lg overflow-x-auto border" style="background: var(--am-surface); border-color: var(--am-line);">{item.commandSummary}</pre>
              {/if}
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onclick={() => handleHitlDecision(item, 'rejected')}
                class="btn-3d btn-3d-secondary px-3.5 py-1.5 rounded-xl text-xs font-bold text-status-danger cursor-pointer"
              >
                Deny
              </button>
              <button
                type="button"
                onclick={() => handleHitlDecision(item, 'approved')}
                class="btn-3d btn-3d-primary px-4 py-1.5 rounded-xl text-xs font-bold text-white cursor-pointer"
              >
                Approve
              </button>
            </div>
          </div>
        {/each}
      {/if}
    </div>
  {/if}
</div>

<VaultCredentialForm
  open={showFormModal}
  initialTab={formInitialTab}
  onClose={() => { showFormModal = false; }}
  onSaved={() => { loadAll(); }}
/>

<VaultDetailDrawer
  credentialName={selectedCredentialName}
  onClose={() => { selectedCredentialName = null; }}
  onUpdated={() => { loadAll(); }}
  onDeleted={() => { loadAll(); }}
/>

{#if showUnlockModal}
  <div
    role="presentation"
    class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
    onclick={(e) => { if (e.target === e.currentTarget) closeUnlockModal(); }}
    onkeydown={(e) => { if (e.key === 'Escape') closeUnlockModal(); }}
  >
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="vault-unlock-title"
      tabindex="-1"
      class="w-full max-w-md rounded-3xl border p-6 space-y-4 shadow-2xl"
      style="background: var(--am-surface); border-color: var(--am-line-strong); color: var(--am-ink);"
    >
      <div>
        <h3 id="vault-unlock-title" class="text-base font-extrabold">
          {unlockInitialize ? 'Initialize Passphrase Vault Lock' : 'Unlock Credentials Vault'}
        </h3>
        <p class="text-xs mt-1" style="color: var(--am-ink-2);">
          Derives the master KEK strictly in RAM with automatic TTL lock. The passphrase is never written to disk.
        </p>
      </div>

      {#if unlockError}
        <div role="alert" class="p-3 rounded-xl text-xs font-bold badge-status badge-status-danger">
          {unlockError}
        </div>
      {/if}

      <form onsubmit={handleUnlockSubmit} class="space-y-3">
        <div>
          <label for="vault-unlock-pass" class="block text-xs font-bold mb-1">Vault Passphrase *</label>
          <input
            id="vault-unlock-pass"
            type="password"
            bind:value={unlockPassphrase}
            autocomplete="current-password"
            required
            class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
            style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
          />
        </div>
        <div>
          <label for="vault-unlock-ttl" class="block text-xs font-bold mb-1">Auto-Lock TTL (minutes)</label>
          <input
            id="vault-unlock-ttl"
            type="number"
            min="1"
            max="1440"
            bind:value={unlockTtlMinutes}
            class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
            style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
          />
        </div>
        <div class="flex items-center justify-end gap-2 pt-3 border-t" style="border-color: var(--am-line);">
          <button
            type="button"
            onclick={closeUnlockModal}
            class="btn-3d btn-3d-secondary px-4 py-2 rounded-xl text-xs font-bold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={unlockBusy}
            class="btn-3d btn-3d-primary px-5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50"
          >
            {unlockBusy ? 'Unlocking…' : (unlockInitialize ? 'Initialize & Unlock' : 'Unlock')}
          </button>
        </div>
      </form>
    </div>
  </div>
{/if}
