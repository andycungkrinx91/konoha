<script lang="ts">
  import { getErrorMessage } from '#lib/api.ts';
  import {
    vaultApi,
    type WebVaultApprovalMode,
    type WebVaultCredentialKind,
    type WebVaultCredentialMeta,
    type VaultImportSource
  } from '#lib/shared/api/vault.ts';
  import { toast } from '#lib/state/toast.svelte.ts';
  import { useScrollLock } from '#lib/scrollLock.svelte.ts';
  import VaultKindSecretFields from './VaultKindSecretFields.svelte';
  import {
    buildKindSecretPayload,
    buildVaultImportPayload,
    createEmptySecretDraft,
    getDefaultToolsForImportSource,
    parseChipList,
    parseDatetimeLocalToUtcIso,
    VAULT_COMMON_TOOLS,
    VAULT_DEFAULT_TOOLS_BY_KIND,
    VAULT_KIND_OPTIONS
  } from './vaultHelpers.ts';

  interface Props {
    open: boolean;
    initialTab?: 'create' | 'import';
    onClose: () => void;
    onSaved: (credential: WebVaultCredentialMeta) => void;
  }

  let { open, initialTab = 'create', onClose, onSaved }: Props = $props();

  let activeTab = $state<'create' | 'import'>('create');
  let name = $state('');
  let kind = $state<WebVaultCredentialKind>('ssh_key');
  let description = $state('');
  let approvalMode = $state<WebVaultApprovalMode>('policy');
  let allowedHostsRaw = $state('');
  let selectedTools = $state<string[]>([...VAULT_DEFAULT_TOOLS_BY_KIND.ssh_key]);
  let customToolInput = $state('');
  let expiresAt = $state('');
  let draft = $state(createEmptySecretDraft());

  // Import-specific state
  let importSource = $state<VaultImportSource>('ssh');
  let importRawContent = $state('');
  let importFilePath = $state('');
  let importUsername = $state('');

  let submitting = $state(false);
  let formError = $state('');

  function wipeAllSecrets() {
    draft = createEmptySecretDraft();
    importRawContent = '';
    importFilePath = '';
    importUsername = '';
    formError = '';
  }

  function resetAllFields() {
    wipeAllSecrets();
    name = '';
    description = '';
    approvalMode = 'policy';
    allowedHostsRaw = '';
    customToolInput = '';
    expiresAt = '';
    selectedTools = activeTab === 'create'
      ? [...VAULT_DEFAULT_TOOLS_BY_KIND[kind]]
      : getDefaultToolsForImportSource(importSource);
  }

  $effect(() => {
    if (open) {
      activeTab = initialTab;
      formError = '';
      selectedTools = initialTab === 'create'
        ? [...VAULT_DEFAULT_TOOLS_BY_KIND[kind]]
        : getDefaultToolsForImportSource(importSource);
    } else {
      wipeAllSecrets();
    }
  });

  useScrollLock(() => open);

  function handleKindChange(nextKind: WebVaultCredentialKind) {
    kind = nextKind;
    draft = createEmptySecretDraft();
    selectedTools = [...VAULT_DEFAULT_TOOLS_BY_KIND[nextKind]];
  }

  function handleImportSourceChange(nextSource: VaultImportSource) {
    importSource = nextSource;
    if (nextSource !== 'ssh') importUsername = '';
    selectedTools = getDefaultToolsForImportSource(nextSource);
  }

  function handleTabChange(nextTab: 'create' | 'import') {
    activeTab = nextTab;
    formError = '';
    selectedTools = nextTab === 'create'
      ? [...VAULT_DEFAULT_TOOLS_BY_KIND[kind]]
      : getDefaultToolsForImportSource(importSource);
  }

  function toggleTool(tool: string) {
    if (selectedTools.includes(tool)) {
      selectedTools = selectedTools.filter((item) => item !== tool);
    } else {
      selectedTools = [...selectedTools, tool];
    }
  }

  function addCustomTool() {
    const clean = customToolInput.trim().toLowerCase();
    if (!clean) return;
    if (!selectedTools.includes(clean)) {
      selectedTools = [...selectedTools, clean];
    }
    customToolInput = '';
  }

  async function handleImportFile(e: Event) {
    formError = '';
    const input = e.currentTarget as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      formError = 'Selected file exceeds 512 KB limit.';
      input.value = '';
      return;
    }
    try {
      importRawContent = await file.text();
    } catch {
      formError = 'Failed to read import file.';
    } finally {
      input.value = '';
    }
  }

  function handleClose() {
    wipeAllSecrets();
    onClose();
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (submitting) return;
    formError = '';

    const alias = name.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(alias)) {
      formError = 'Alias must start with a letter or digit and use only a-z, 0-9, ".", "_", "-".';
      return;
    }
    const allowedHosts = parseChipList(allowedHostsRaw);
    const allowedTools = [...selectedTools];
    const parsedExpiresAt = parseDatetimeLocalToUtcIso(expiresAt);
    if (expiresAt.trim() && parsedExpiresAt === null) {
      formError = 'Expiration date is invalid.';
      return;
    }

    submitting = true;
    try {
      let credential: WebVaultCredentialMeta;
      if (activeTab === 'create') {
        const built = buildKindSecretPayload(kind, draft);
        if (!built.ok) {
          formError = built.error;
          return;
        }
        const res = await vaultApi.createCredential({
          name: alias,
          kind,
          description: description.trim() || undefined,
          payload: built.payload,
          approvalMode,
          allowedHosts,
          allowedTools,
          expiresAt: parsedExpiresAt
        });
        credential = res.credential;
      } else {
        if (!importRawContent.trim() && !importFilePath.trim()) {
          formError = 'Paste file content, choose a local file, or enter a local file path to import.';
          return;
        }
        const importPayload = buildVaultImportPayload({
          source: importSource,
          name: alias,
          rawContent: importRawContent,
          filePath: importFilePath,
          username: importUsername,
          approvalMode,
          allowedHosts,
          allowedTools,
          description,
          expiresAt: parsedExpiresAt
        });
        const res = await vaultApi.importCredential(importPayload);
        credential = res.credential;
      }
      resetAllFields();
      toast.success(`Credential "${credential.name}" sealed in encrypted vault.`);
      onSaved(credential);
      onClose();
    } catch (err: unknown) {
      formError = getErrorMessage(err);
    } finally {
      submitting = false;
    }
  }
</script>

{#if open}
  <div
    role="presentation"
    class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm"
    onclick={(e) => { if (e.target === e.currentTarget) handleClose(); }}
    onkeydown={(e) => { if (e.key === 'Escape') handleClose(); }}
  >
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="vault-form-title"
      tabindex="-1"
      data-testid="vault-credential-modal"
      class="relative w-full max-w-2xl max-h-[90vh] flex flex-col rounded-3xl border shadow-2xl overflow-hidden"
      style="background: var(--am-surface); border-color: var(--am-line-strong); color: var(--am-ink);"
    >
      <div class="flex items-center justify-between px-6 py-4 border-b shrink-0" style="border-color: var(--am-line);">
        <div>
          <h3 id="vault-form-title" class="text-base font-extrabold">
            {activeTab === 'create' ? 'Add Encrypted Credential' : 'Import Local Credential'}
          </h3>
          <p class="text-[11px] font-medium mt-0.5" style="color: var(--am-ink-2);">
            Secrets are encrypted with AES-256-GCM AAD (`enc:v3:`) and cleared from browser memory immediately on save.
          </p>
        </div>
        <button
          type="button"
          onclick={handleClose}
          aria-label="Close modal"
          class="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer hover-bg-muted"
          style="color: var(--am-ink-2);"
        >
          <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div class="px-6 pt-3 flex items-center gap-2 border-b shrink-0" style="border-color: var(--am-line);">
        <button
          type="button"
          onclick={() => handleTabChange('create')}
          class="px-4 py-2 text-xs font-bold border-b-2 transition-colors cursor-pointer"
          style={activeTab === 'create'
            ? 'border-color: var(--theme-focus); color: var(--am-ink);'
            : 'border-color: transparent; color: var(--am-ink-2);'}
        >
          Create Credential
        </button>
        <button
          type="button"
          onclick={() => handleTabChange('import')}
          class="px-4 py-2 text-xs font-bold border-b-2 transition-colors cursor-pointer"
          style={activeTab === 'import'
            ? 'border-color: var(--theme-focus); color: var(--am-ink);'
            : 'border-color: transparent; color: var(--am-ink-2);'}
        >
          Import (SSH / Kube / AWS)
        </button>
      </div>

      <form onsubmit={handleSubmit} class="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {#if formError}
          <div role="alert" class="p-3 rounded-xl text-xs font-bold badge-status badge-status-danger">
            {formError}
          </div>
        {/if}

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label for="vault-cred-alias" class="block text-xs font-bold mb-1">Credential Alias *</label>
            <input
              id="vault-cred-alias"
              type="text"
              bind:value={name}
              placeholder="prod-bastion / aws-staging"
              required
              class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
              style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
            />
          </div>

          {#if activeTab === 'create'}
            <div>
              <label for="vault-cred-kind" class="block text-xs font-bold mb-1">Credential Kind *</label>
              <select
                id="vault-cred-kind"
                value={kind}
                onchange={(e) => handleKindChange((e.currentTarget as HTMLSelectElement).value as WebVaultCredentialKind)}
                class="w-full px-3 py-2 rounded-xl text-xs font-semibold border input-theme"
                style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
              >
                {#each VAULT_KIND_OPTIONS as opt (opt.id)}
                  <option value={opt.id}>{opt.label}</option>
                {/each}
              </select>
            </div>
          {:else}
            <div>
              <label for="vault-import-source" class="block text-xs font-bold mb-1">Import Format *</label>
              <select
                id="vault-import-source"
                value={importSource}
                onchange={(e) => handleImportSourceChange((e.currentTarget as HTMLSelectElement).value as VaultImportSource)}
                class="w-full px-3 py-2 rounded-xl text-xs font-semibold border input-theme"
                style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
              >
                <option value="ssh">SSH Private Key (.pem / id_ed25519)</option>
                <option value="kubeconfig">Kubeconfig YAML</option>
                <option value="aws">AWS Credentials INI</option>
              </select>
            </div>
          {/if}
        </div>

        {#if activeTab === 'create'}
          <VaultKindSecretFields {kind} bind:draft idPrefix="vault-create" />
        {:else}
          <div class="space-y-3">
            {#if importSource === 'ssh'}
              <div>
                <label for="vault-import-user" class="block text-xs font-bold mb-1">SSH Username</label>
                <input
                  id="vault-import-user"
                  type="text"
                  bind:value={importUsername}
                  placeholder="ubuntu / deploy"
                  class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
                  style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
                />
              </div>
            {/if}
            <div>
              <div class="flex items-center justify-between mb-1">
                <label for="vault-import-raw" class="text-xs font-bold">Paste Credential Content</label>
                <label class="text-[11px] font-bold underline cursor-pointer" style="color: var(--theme-focus);">
                  Pick local file
                  <input type="file" class="sr-only" onchange={handleImportFile} />
                </label>
              </div>
              <textarea
                id="vault-import-raw"
                rows="4"
                bind:value={importRawContent}
                placeholder="Paste key / kubeconfig / AWS credentials block here…"
                class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
                style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
              ></textarea>
            </div>
            <div>
              <label for="vault-import-path" class="block text-xs font-bold mb-1">Or Local File Path on Host</label>
              <input
                id="vault-import-path"
                type="text"
                bind:value={importFilePath}
                placeholder="~/.ssh/id_ed25519 or ~/.kube/config"
                class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
                style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
              />
            </div>
          </div>
        {/if}

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t" style="border-color: var(--am-line);">
          <div>
            <label for="vault-approval-mode" class="block text-xs font-bold mb-1">Approval Mode</label>
            <select
              id="vault-approval-mode"
              bind:value={approvalMode}
              class="w-full px-3 py-2 rounded-xl text-xs font-semibold border input-theme"
              style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
            >
              <option value="policy">Policy (Default)</option>
              <option value="always_ask">Always Ask (Human HITL)</option>
              <option value="always_allow">Always Allow (Scoped Hosts/Tools)</option>
            </select>
          </div>
          <div>
            <label for="vault-expires" class="block text-xs font-bold mb-1">Expiration (Optional)</label>
            <input
              id="vault-expires"
              type="datetime-local"
              bind:value={expiresAt}
              class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
              style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
            />
          </div>
        </div>

        <div>
          <label for="vault-allowed-hosts" class="block text-xs font-bold mb-1">Allowed Hosts (comma or space separated)</label>
          <input
            id="vault-allowed-hosts"
            type="text"
            bind:value={allowedHostsRaw}
            placeholder="bastion.internal.example, *.prod.example"
            class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
            style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
          />
        </div>

        <div class="space-y-2">
          <div class="text-xs font-bold">Allowed Broker Tools</div>
          <div class="flex flex-wrap gap-1.5">
            {#each VAULT_COMMON_TOOLS as tool (tool)}
              <button
                type="button"
                onclick={() => toggleTool(tool)}
                class="px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold border transition-all cursor-pointer"
                style={selectedTools.includes(tool)
                  ? 'background: var(--theme-4gradient); color: #ffffff; border-color: transparent;'
                  : 'background: var(--am-well-bg); color: var(--am-ink-2); border-color: var(--am-line);'}
              >
                {tool}
              </button>
            {/each}
          </div>
          <div class="flex items-center gap-2">
            <label for="vault-custom-tool" class="sr-only">Add custom tool</label>
            <input
              id="vault-custom-tool"
              type="text"
              bind:value={customToolInput}
              placeholder="Add custom tool name…"
              class="px-3 py-1.5 rounded-xl text-xs font-mono border flex-1 input-theme"
              style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
            />
            <button
              type="button"
              onclick={addCustomTool}
              class="btn-3d btn-3d-secondary px-3 py-1.5 rounded-xl text-xs font-bold cursor-pointer"
            >
              Add Tool
            </button>
          </div>
        </div>

        <div>
          <label for="vault-desc" class="block text-xs font-bold mb-1">Description</label>
          <input
            id="vault-desc"
            type="text"
            bind:value={description}
            placeholder="Purpose, environment, or owner"
            class="w-full px-3 py-2 rounded-xl text-xs border input-theme"
            style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
          />
        </div>

        <div class="flex items-center justify-end gap-2.5 pt-4 border-t" style="border-color: var(--am-line);">
          <button
            type="button"
            onclick={handleClose}
            class="btn-3d btn-3d-secondary px-4 py-2 rounded-xl text-xs font-bold cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            data-testid="vault-form-submit"
            class="btn-3d btn-3d-primary px-5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50"
          >
            {submitting ? 'Sealing…' : (activeTab === 'create' ? 'Seal Credential' : 'Import & Seal')}
          </button>
        </div>
      </form>
    </div>
  </div>
{/if}
