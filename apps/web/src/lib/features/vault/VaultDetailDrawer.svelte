<script lang="ts">
  import { getErrorMessage } from '#lib/api.ts';
  import {
    vaultApi,
    type WebVaultApprovalMode,
    type WebVaultCredentialMeta,
    type WebVaultPolicyRuleInput
  } from '#lib/shared/api/vault.ts';
  import { confirm } from '#lib/state/dialog.svelte.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import { useScrollLock } from '#lib/scrollLock.svelte.ts';
  import VaultKindSecretFields from './VaultKindSecretFields.svelte';
  import {
    approvalBadgeClass,
    buildKindSecretPayload,
    createEmptySecretDraft,
    formatUtcIsoToDatetimeLocal,
    formatVaultTimestamp,
    parseChipList,
    parseDatetimeLocalToUtcIso,
    VAULT_APPROVAL_LABELS,
    VAULT_KIND_LABELS
  } from './vaultHelpers.ts';

  interface Props {
    credentialName: string | null;
    onClose: () => void;
    onUpdated: () => void;
    onDeleted: (name: string) => void;
  }

  let { credentialName, onClose, onUpdated, onDeleted }: Props = $props();

  let loading = $state(false);
  let saving = $state(false);
  let drawerError = $state('');
  let credential = $state<WebVaultCredentialMeta | null>(null);

  let description = $state('');
  let approvalMode = $state<WebVaultApprovalMode>('policy');
  let allowedHostsRaw = $state('');
  let allowedToolsRaw = $state('');
  let expiresAt = $state('');
  let policies = $state<WebVaultPolicyRuleInput[]>([]);

  let showRotate = $state(false);
  let rotateDraft = $state(createEmptySecretDraft());

  const isOpen = $derived(Boolean(credentialName));
  useScrollLock(() => isOpen);

  function clearRotateDraft() {
    rotateDraft = createEmptySecretDraft();
    showRotate = false;
  }

  async function loadDetail(name: string) {
    loading = true;
    drawerError = '';
    clearRotateDraft();
    try {
      const res = await vaultApi.getCredential(name);
      credential = res.credential;
      description = res.credential.description || '';
      approvalMode = res.credential.approvalMode;
      allowedHostsRaw = (res.credential.allowedHosts || []).join(', ');
      allowedToolsRaw = (res.credential.allowedTools || []).join(', ');
      expiresAt = formatUtcIsoToDatetimeLocal(res.credential.expiresAt);
      policies = (res.policies || []).map((p) => ({
        id: p.id,
        toolName: p.toolName,
        commandPattern: p.commandPattern,
        requireHitl: p.requireHitl,
        maxTtlSeconds: p.maxTtlSeconds
      }));
    } catch (err: unknown) {
      drawerError = getErrorMessage(err);
      credential = null;
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (credentialName) {
      loadDetail(credentialName);
    } else {
      credential = null;
      clearRotateDraft();
    }
  });

  function addPolicyRow() {
    policies = [
      ...policies,
      { toolName: '', commandPattern: '*', requireHitl: false, maxTtlSeconds: 300 }
    ];
  }

  function removePolicyRow(index: number) {
    policies = policies.filter((_, idx) => idx !== index);
  }

  function handleClose() {
    clearRotateDraft();
    onClose();
  }

  async function handleSave(e: SubmitEvent) {
    e.preventDefault();
    if (!credential || saving) return;
    drawerError = '';

    let rotatePayload: Record<string, unknown> | undefined;
    if (showRotate) {
      const built = buildKindSecretPayload(credential.kind, rotateDraft);
      if (!built.ok) {
        drawerError = built.error;
        return;
      }
      rotatePayload = built.payload;
    }

    const parsedExpiresAt = parseDatetimeLocalToUtcIso(expiresAt);
    if (expiresAt.trim() && parsedExpiresAt === null) {
      drawerError = 'Expiration date is invalid.';
      return;
    }

    const cleanPolicies = policies
      .map((p) => ({
        ...(p.id ? { id: p.id } : {}),
        toolName: p.toolName.trim(),
        commandPattern: (p.commandPattern || '*').trim() || '*',
        requireHitl: Boolean(p.requireHitl),
        maxTtlSeconds: Number(p.maxTtlSeconds) > 0 ? Math.floor(Number(p.maxTtlSeconds)) : 300
      }))
      .filter((p) => p.toolName.length > 0);

    saving = true;
    try {
      const res = await vaultApi.updateCredential(credential.name, {
        description: description.trim(),
        approvalMode,
        allowedHosts: parseChipList(allowedHostsRaw),
        allowedTools: parseChipList(allowedToolsRaw),
        expiresAt: parsedExpiresAt,
        policies: cleanPolicies,
        ...(rotatePayload ? { rotatePayload } : {})
      });
      credential = res.credential;
      expiresAt = formatUtcIsoToDatetimeLocal(res.credential.expiresAt);
      policies = (res.policies || []).map((p) => ({
        id: p.id,
        toolName: p.toolName,
        commandPattern: p.commandPattern,
        requireHitl: p.requireHitl,
        maxTtlSeconds: p.maxTtlSeconds
      }));
      clearRotateDraft();
      toast.success(
        rotatePayload
          ? `Credential "${credential.name}" rotated to key v${credential.keyVersion} and saved.`
          : `Updated metadata & policies for "${credential.name}".`
      );
      onUpdated();
    } catch (err: unknown) {
      drawerError = getErrorMessage(err);
    } finally {
      saving = false;
    }
  }

  async function handleDelete() {
    if (!credential) return;
    const confirmed = await confirm({
      title: `Delete "${credential.name}"?`,
      message: 'This permanently removes the encrypted secret and all associated tool policies.',
      confirmText: 'Delete Credential',
      variant: 'danger'
    });
    if (!confirmed) return;

    saving = true;
    try {
      await vaultApi.deleteCredential(credential.name);
      const removed = credential.name;
      clearRotateDraft();
      toast.success(`Deleted credential "${removed}".`);
      onDeleted(removed);
      onClose();
    } catch (err: unknown) {
      drawerError = getErrorMessage(err);
    } finally {
      saving = false;
    }
  }
</script>

{#if isOpen}
  <div
    role="presentation"
    class="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-sm"
    onclick={(e) => { if (e.target === e.currentTarget) handleClose(); }}
    onkeydown={(e) => { if (e.key === 'Escape') handleClose(); }}
  >
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="vault-drawer-title"
      tabindex="-1"
      data-testid="vault-detail-drawer"
      class="w-full max-w-xl h-full flex flex-col border-l shadow-2xl overflow-hidden"
      style="background: var(--am-surface); border-color: var(--am-line-strong); color: var(--am-ink);"
    >
      <div class="flex items-center justify-between px-6 py-4 border-b shrink-0" style="border-color: var(--am-line);">
        <div class="min-w-0">
          <h3 id="vault-drawer-title" class="text-base font-extrabold truncate font-mono">
            {credentialName}
          </h3>
          {#if credential}
            <div class="flex items-center gap-2 mt-1 flex-wrap">
              <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold badge-status badge-status-info">
                {VAULT_KIND_LABELS[credential.kind]}
              </span>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold {approvalBadgeClass(credential.approvalMode)}">
                {VAULT_APPROVAL_LABELS[credential.approvalMode]}
              </span>
              <span class="text-[10px] font-mono" style="color: var(--am-ink-3);">
                key v{credential.keyVersion}
              </span>
            </div>
          {/if}
        </div>
        <button
          type="button"
          onclick={handleClose}
          aria-label="Close detail drawer"
          class="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer hover-bg-muted"
          style="color: var(--am-ink-2);"
        >
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="flex-1 overflow-y-auto px-6 py-4 space-y-5">
        {#if drawerError}
          <div role="alert" class="p-3 rounded-xl text-xs font-bold badge-status badge-status-danger">
            {drawerError}
          </div>
        {/if}

        {#if loading}
          <p class="text-xs font-semibold py-8 text-center" style="color: var(--am-ink-2);">
            Loading credential metadata…
          </p>
        {:else if credential}
          <div class="rounded-2xl border p-4 space-y-2 text-xs" style="background: var(--am-well-bg); border-color: var(--am-line);">
            <div class="flex items-center justify-between">
              <span class="font-bold uppercase text-[10px] tracking-wider" style="color: var(--am-ink-3);">
                Non-Secret Metadata (Zero Plaintext)
              </span>
              <span class="font-mono text-[10px]" style="color: var(--am-ink-3);">
                Last used: {formatVaultTimestamp(credential.lastUsedAt)}
              </span>
            </div>
            <div class="grid grid-cols-2 gap-2 font-mono text-[11px]">
              {#if credential.metadata.fingerprint}
                <div class="col-span-2 truncate">
                  <span style="color: var(--am-ink-3);">Fingerprint:</span> {credential.metadata.fingerprint}
                </div>
              {/if}
              {#if credential.metadata.username}
                <div><span style="color: var(--am-ink-3);">User:</span> {credential.metadata.username}</div>
              {/if}
              {#if credential.metadata.region}
                <div><span style="color: var(--am-ink-3);">Region:</span> {credential.metadata.region}</div>
              {/if}
              {#if credential.metadata.defaultContext}
                <div><span style="color: var(--am-ink-3);">Context:</span> {credential.metadata.defaultContext}</div>
              {/if}
              {#if credential.metadata.baseUrl}
                <div class="col-span-2 truncate"><span style="color: var(--am-ink-3);">Base URL:</span> {credential.metadata.baseUrl}</div>
              {/if}
              {#if credential.metadata.envVarName}
                <div><span style="color: var(--am-ink-3);">Env Var:</span> {credential.metadata.envVarName}</div>
              {/if}
            </div>
          </div>

          <form onsubmit={handleSave} class="space-y-4">
            <div>
              <label for="drawer-desc" class="block text-xs font-bold mb-1">Description</label>
              <input
                id="drawer-desc"
                type="text"
                bind:value={description}
                class="w-full px-3 py-2 rounded-xl text-xs border input-theme"
                style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
              />
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="drawer-approval" class="block text-xs font-bold mb-1">Approval Mode</label>
                <select
                  id="drawer-approval"
                  bind:value={approvalMode}
                  class="w-full px-3 py-2 rounded-xl text-xs font-semibold border input-theme"
                  style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
                >
                  <option value="policy">Policy</option>
                  <option value="always_ask">Always Ask (HITL)</option>
                  <option value="always_allow">Always Allow</option>
                </select>
              </div>
              <div>
                <label for="drawer-expires" class="block text-xs font-bold mb-1">Expires At</label>
                <input
                  id="drawer-expires"
                  type="datetime-local"
                  bind:value={expiresAt}
                  class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
                  style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
                />
              </div>
            </div>

            <div>
              <label for="drawer-hosts" class="block text-xs font-bold mb-1">Allowed Hosts</label>
              <input
                id="drawer-hosts"
                type="text"
                bind:value={allowedHostsRaw}
                placeholder="host1.example.com, *.staging.internal"
                class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
                style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
              />
            </div>

            <div>
              <label for="drawer-tools" class="block text-xs font-bold mb-1">Allowed Tools</label>
              <input
                id="drawer-tools"
                type="text"
                bind:value={allowedToolsRaw}
                placeholder="ssh, scp, rsync"
                class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
                style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
              />
            </div>

            <div class="space-y-2 pt-2 border-t" style="border-color: var(--am-line);">
              <div class="flex items-center justify-between">
                <span class="text-xs font-bold">Per-Tool Policy Rules</span>
                <button
                  type="button"
                  onclick={addPolicyRow}
                  class="text-xs font-bold underline cursor-pointer"
                  style="color: var(--theme-focus);"
                >
                  + Add Rule
                </button>
              </div>
              {#if policies.length === 0}
                <p class="text-[11px]" style="color: var(--am-ink-3);">
                  No explicit per-tool policy rules configured.
                </p>
              {:else}
                <div class="space-y-2">
                  {#each policies as rule, idx (idx)}
                    <div class="p-2.5 rounded-xl border grid grid-cols-12 gap-2 items-center" style="background: var(--am-well-bg); border-color: var(--am-line);">
                      <input
                        type="text"
                        aria-label="Tool name for rule {idx + 1}"
                        bind:value={rule.toolName}
                        placeholder="tool (e.g. ssh)"
                        class="col-span-3 px-2 py-1.5 rounded-lg text-[11px] font-mono border input-theme"
                        style="background: var(--am-surface); border-color: var(--am-line-strong); color: var(--am-ink);"
                      />
                      <input
                        type="text"
                        aria-label="Command pattern for rule {idx + 1}"
                        bind:value={rule.commandPattern}
                        placeholder="pattern (*)"
                        class="col-span-4 px-2 py-1.5 rounded-lg text-[11px] font-mono border input-theme"
                        style="background: var(--am-surface); border-color: var(--am-line-strong); color: var(--am-ink);"
                      />
                      <label class="col-span-3 flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer">
                        <input type="checkbox" bind:checked={rule.requireHitl} />
                        <span>HITL</span>
                      </label>
                      <button
                        type="button"
                        onclick={() => removePolicyRow(idx)}
                        aria-label="Remove policy rule {idx + 1}"
                        class="col-span-2 text-[11px] font-bold text-status-danger cursor-pointer text-right"
                      >
                        Remove
                      </button>
                    </div>
                  {/each}
                </div>
              {/if}
            </div>

            <div class="space-y-3 pt-2 border-t" style="border-color: var(--am-line);">
              <button
                type="button"
                onclick={() => { showRotate = !showRotate; if (!showRotate) rotateDraft = createEmptySecretDraft(); }}
                class="btn-3d btn-3d-secondary w-full px-3.5 py-2 rounded-xl text-xs font-bold flex items-center justify-between cursor-pointer"
              >
                <span>Rotate Encrypted Secret (re-seals with key v{credential.keyVersion + 1})</span>
                <span>{showRotate ? 'Hide' : 'Open'}</span>
              </button>
              {#if showRotate}
                <div class="p-3.5 rounded-2xl border space-y-2" style="background: var(--am-well-bg); border-color: var(--am-line-strong);">
                  <p class="text-[11px] font-semibold" style="color: var(--am-ink-2);">
                    Enter replacement secret material. Input is cleared immediately after rotation.
                  </p>
                  <VaultKindSecretFields kind={credential.kind} bind:draft={rotateDraft} idPrefix="vault-rotate" />
                </div>
              {/if}
            </div>

            <div class="flex items-center justify-between gap-3 pt-4 border-t" style="border-color: var(--am-line);">
              <button
                type="button"
                onclick={handleDelete}
                disabled={saving}
                class="btn-3d btn-3d-secondary px-3.5 py-2 rounded-xl text-xs font-bold text-status-danger cursor-pointer disabled:opacity-50"
              >
                Delete
              </button>
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  onclick={handleClose}
                  class="btn-3d btn-3d-secondary px-4 py-2 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  class="btn-3d btn-3d-primary px-5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </div>
          </form>
        {/if}
      </div>
    </div>
  </div>
{/if}
