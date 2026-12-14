<script lang="ts">
  import type { WebVaultCredentialKind } from '#lib/shared/api/vault.ts';
  import type { VaultSecretDraftFields } from './vaultHelpers.ts';

  interface Props {
    kind: WebVaultCredentialKind;
    draft: VaultSecretDraftFields;
    idPrefix?: string;
  }

  let { kind, draft = $bindable(), idPrefix = 'vault-secret' }: Props = $props();
  let fileError = $state('');

  async function handleFileInput(e: Event, targetField: 'privateKeyPem' | 'kubeconfigYaml') {
    fileError = '';
    const input = e.currentTarget as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      fileError = 'File exceeds 512 KB limit.';
      input.value = '';
      return;
    }
    try {
      const content = await file.text();
      draft[targetField] = content;
    } catch {
      fileError = 'Unable to read selected file.';
    } finally {
      input.value = '';
    }
  }
</script>

<div class="space-y-3">
  {#if fileError}
    <p class="text-xs font-bold text-status-danger">{fileError}</p>
  {/if}

  {#if kind === 'ak_sk'}
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label for="{idPrefix}-ak" class="block text-xs font-bold mb-1">Access Key ID *</label>
        <input
          id="{idPrefix}-ak"
          type="text"
          bind:value={draft.accessKeyId}
          autocomplete="off"
          placeholder="AKIA…"
          required
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
      <div>
        <label for="{idPrefix}-sk" class="block text-xs font-bold mb-1">Secret Access Key *</label>
        <input
          id="{idPrefix}-sk"
          type="password"
          bind:value={draft.secretAccessKey}
          autocomplete="new-password"
          placeholder="Secret key"
          required
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div>
        <label for="{idPrefix}-region" class="block text-xs font-bold mb-1">Region</label>
        <input
          id="{idPrefix}-region"
          type="text"
          bind:value={draft.region}
          placeholder="ap-southeast-1"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
      <div>
        <label for="{idPrefix}-endpoint" class="block text-xs font-bold mb-1">Endpoint URL</label>
        <input
          id="{idPrefix}-endpoint"
          type="url"
          bind:value={draft.endpointUrl}
          placeholder="https://s3.example.com"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
      <div>
        <label for="{idPrefix}-st" class="block text-xs font-bold mb-1">Session Token</label>
        <input
          id="{idPrefix}-st"
          type="password"
          bind:value={draft.sessionToken}
          autocomplete="new-password"
          placeholder="Optional STS token"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
    </div>
  {:else if kind === 'ssh_key'}
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div>
        <label for="{idPrefix}-ssh-user" class="block text-xs font-bold mb-1">SSH Username *</label>
        <input
          id="{idPrefix}-ssh-user"
          type="text"
          bind:value={draft.username}
          placeholder="ubuntu / deploy"
          required
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
      <div>
        <label for="{idPrefix}-ssh-port" class="block text-xs font-bold mb-1">Default Port</label>
        <input
          id="{idPrefix}-ssh-port"
          type="number"
          min="1"
          max="65535"
          bind:value={draft.defaultPort}
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
      <div>
        <label for="{idPrefix}-ssh-pass" class="block text-xs font-bold mb-1">Key Passphrase</label>
        <input
          id="{idPrefix}-ssh-pass"
          type="password"
          bind:value={draft.sshPassphrase}
          autocomplete="new-password"
          placeholder="Optional"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
    </div>
    <div>
      <div class="flex items-center justify-between mb-1">
        <label for="{idPrefix}-pem" class="text-xs font-bold">Private Key PEM *</label>
        <label class="text-[11px] font-bold underline cursor-pointer" style="color: var(--theme-focus);">
          Load .pem / key file
          <input
            type="file"
            accept=".pem,.key,.ppk,text/plain"
            class="sr-only"
            onchange={(e) => handleFileInput(e, 'privateKeyPem')}
          />
        </label>
      </div>
      <textarea
        id="{idPrefix}-pem"
        rows="4"
        bind:value={draft.privateKeyPem}
        placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
        required
        class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
        style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
      ></textarea>
    </div>
  {:else if kind === 'token'}
    <div>
      <label for="{idPrefix}-token" class="block text-xs font-bold mb-1">Token Value *</label>
      <input
        id="{idPrefix}-token"
        type="password"
        bind:value={draft.token}
        autocomplete="new-password"
        placeholder="ghp_… / bearer token"
        required
        class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
        style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
      />
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label for="{idPrefix}-token-type" class="block text-xs font-bold mb-1">Token Type</label>
        <select
          id="{idPrefix}-token-type"
          bind:value={draft.tokenType}
          class="w-full px-3 py-2 rounded-xl text-xs font-semibold border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        >
          <option value="bearer">Bearer</option>
          <option value="pat">Personal Access Token (PAT)</option>
          <option value="oauth">OAuth</option>
        </select>
      </div>
      <div>
        <label for="{idPrefix}-scopes" class="block text-xs font-bold mb-1">Scopes (comma-separated)</label>
        <input
          id="{idPrefix}-scopes"
          type="text"
          bind:value={draft.scopesRaw}
          placeholder="repo, read:org"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
    </div>
  {:else if kind === 'api_key'}
    <div>
      <label for="{idPrefix}-apikey" class="block text-xs font-bold mb-1">API Key *</label>
      <input
        id="{idPrefix}-apikey"
        type="password"
        bind:value={draft.apiKey}
        autocomplete="new-password"
        placeholder="Secret API key"
        required
        class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
        style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
      />
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div>
        <label for="{idPrefix}-header" class="block text-xs font-bold mb-1">Header Name</label>
        <input
          id="{idPrefix}-header"
          type="text"
          bind:value={draft.headerName}
          placeholder="Authorization"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
      <div>
        <label for="{idPrefix}-prefix" class="block text-xs font-bold mb-1">Header Prefix</label>
        <input
          id="{idPrefix}-prefix"
          type="text"
          bind:value={draft.prefix}
          placeholder="Bearer"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
      <div>
        <label for="{idPrefix}-baseurl" class="block text-xs font-bold mb-1">Base URL</label>
        <input
          id="{idPrefix}-baseurl"
          type="url"
          bind:value={draft.baseUrl}
          placeholder="https://api.service.com"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
    </div>
  {:else if kind === 'username_password'}
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label for="{idPrefix}-user" class="block text-xs font-bold mb-1">Username *</label>
        <input
          id="{idPrefix}-user"
          type="text"
          bind:value={draft.username}
          autocomplete="off"
          required
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
      <div>
        <label for="{idPrefix}-pass" class="block text-xs font-bold mb-1">Password *</label>
        <input
          id="{idPrefix}-pass"
          type="password"
          bind:value={draft.password}
          autocomplete="new-password"
          required
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label for="{idPrefix}-service" class="block text-xs font-bold mb-1">Service</label>
        <input
          id="{idPrefix}-service"
          type="text"
          bind:value={draft.service}
          placeholder="postgres / registry"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
      <div>
        <label for="{idPrefix}-domain" class="block text-xs font-bold mb-1">Domain / Realm</label>
        <input
          id="{idPrefix}-domain"
          type="text"
          bind:value={draft.domain}
          placeholder="Optional"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
    </div>
  {:else if kind === 'kubeconfig'}
    <div>
      <div class="flex items-center justify-between mb-1">
        <label for="{idPrefix}-kube" class="text-xs font-bold">Kubeconfig YAML *</label>
        <label class="text-[11px] font-bold underline cursor-pointer" style="color: var(--theme-focus);">
          Load YAML file
          <input
            type="file"
            accept=".yaml,.yml,.conf,text/plain"
            class="sr-only"
            onchange={(e) => handleFileInput(e, 'kubeconfigYaml')}
          />
        </label>
      </div>
      <textarea
        id="{idPrefix}-kube"
        rows="5"
        bind:value={draft.kubeconfigYaml}
        placeholder="apiVersion: v1&#10;kind: Config"
        required
        class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
        style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
      ></textarea>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label for="{idPrefix}-ctx" class="block text-xs font-bold mb-1">Default Context</label>
        <input
          id="{idPrefix}-ctx"
          type="text"
          bind:value={draft.defaultContext}
          placeholder="prod-cluster"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
      <div>
        <label for="{idPrefix}-ns" class="block text-xs font-bold mb-1">Default Namespace</label>
        <input
          id="{idPrefix}-ns"
          type="text"
          bind:value={draft.defaultNamespace}
          placeholder="default"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
    </div>
  {:else}
    <div>
      <label for="{idPrefix}-generic" class="block text-xs font-bold mb-1">Secret Value *</label>
      <textarea
        id="{idPrefix}-generic"
        rows="3"
        bind:value={draft.secretValue}
        placeholder="Encrypted secret payload"
        required
        class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
        style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
      ></textarea>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div>
        <label for="{idPrefix}-env" class="block text-xs font-bold mb-1">Target Env Variable</label>
        <input
          id="{idPrefix}-env"
          type="text"
          bind:value={draft.envVarName}
          placeholder="MY_SERVICE_SECRET"
          class="w-full px-3 py-2 rounded-xl text-xs font-mono border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
      <div>
        <label for="{idPrefix}-notes" class="block text-xs font-bold mb-1">Private Notes</label>
        <input
          id="{idPrefix}-notes"
          type="text"
          bind:value={draft.notes}
          placeholder="Encrypted notes"
          class="w-full px-3 py-2 rounded-xl text-xs border input-theme"
          style="background: var(--am-well-bg); border-color: var(--am-line-strong); color: var(--am-ink);"
        />
      </div>
    </div>
  {/if}
</div>
