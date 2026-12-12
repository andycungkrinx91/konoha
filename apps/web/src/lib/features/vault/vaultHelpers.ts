import type {
  WebVaultApprovalMode,
  WebVaultAuditDecision,
  WebVaultCredentialKind,
  WebVaultKeyProviderMode
} from '#lib/shared/api/vault.ts';

export const VAULT_KIND_OPTIONS: ReadonlyArray<{ id: WebVaultCredentialKind; label: string; short: string }> = [
  { id: 'ssh_key', label: 'SSH Key', short: 'SSH' },
  { id: 'ak_sk', label: 'AK/SK', short: 'AK/SK' },
  { id: 'token', label: 'Token', short: 'Token' },
  { id: 'api_key', label: 'API Key', short: 'API Key' },
  { id: 'username_password', label: 'User/Pass', short: 'User/Pass' },
  { id: 'kubeconfig', label: 'Kubeconfig', short: 'Kube' },
  { id: 'secret', label: 'Secret', short: 'Secret' }
];

export const VAULT_KIND_LABELS: Record<WebVaultCredentialKind, string> = Object.fromEntries(
  VAULT_KIND_OPTIONS.map((opt) => [opt.id, opt.label])
) as Record<WebVaultCredentialKind, string>;

export const VAULT_APPROVAL_LABELS: Record<WebVaultApprovalMode, string> = {
  always_allow: 'Always Allow',
  policy: 'Policy',
  always_ask: 'Always Ask (HITL)'
};

export const VAULT_KEY_MODE_LABELS: Record<WebVaultKeyProviderMode, string> = {
  passphrase: 'Passphrase (RAM KEK)',
  os_keychain: 'OS Keychain',
  sidecar: 'Sidecar (0600)'
};

export const VAULT_COMMON_TOOLS: readonly string[] = [
  'ssh',
  'scp',
  'sftp',
  'rsync',
  'kubectl',
  'helm',
  'aws',
  'terraform',
  's3',
  'http',
  'curl',
  'gh',
  'psql',
  'mysql',
  'docker',
  'custom'
];

export const VAULT_DEFAULT_TOOLS_BY_KIND: Record<WebVaultCredentialKind, string[]> = {
  ssh_key: ['ssh', 'scp', 'rsync'],
  ak_sk: ['aws', 's3', 'terraform'],
  token: ['gh', 'http', 'curl'],
  api_key: ['http', 'curl'],
  username_password: ['psql', 'mysql', 'docker'],
  kubeconfig: ['kubectl', 'helm'],
  secret: ['custom']
};

export interface VaultSecretDraftFields {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  region: string;
  endpointUrl: string;
  privateKeyPem: string;
  sshPassphrase: string;
  username: string;
  defaultPort: string;
  knownHostsEntry: string;
  token: string;
  tokenType: 'bearer' | 'pat' | 'oauth';
  scopesRaw: string;
  apiKey: string;
  headerName: string;
  prefix: string;
  baseUrl: string;
  password: string;
  domain: string;
  service: string;
  kubeconfigYaml: string;
  defaultContext: string;
  defaultNamespace: string;
  secretValue: string;
  envVarName: string;
  notes: string;
}

export function createEmptySecretDraft(): VaultSecretDraftFields {
  return {
    accessKeyId: '',
    secretAccessKey: '',
    sessionToken: '',
    region: '',
    endpointUrl: '',
    privateKeyPem: '',
    sshPassphrase: '',
    username: '',
    defaultPort: '22',
    knownHostsEntry: '',
    token: '',
    tokenType: 'bearer',
    scopesRaw: '',
    apiKey: '',
    headerName: 'Authorization',
    prefix: 'Bearer',
    baseUrl: '',
    password: '',
    domain: '',
    service: '',
    kubeconfigYaml: '',
    defaultContext: '',
    defaultNamespace: '',
    secretValue: '',
    envVarName: '',
    notes: ''
  };
}

export function parseChipList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\s,]+/)) {
    const clean = part.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function buildKindSecretPayload(
  kind: WebVaultCredentialKind,
  draft: VaultSecretDraftFields
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  if (kind === 'ak_sk') {
    if (!draft.accessKeyId.trim() || !draft.secretAccessKey.trim()) {
      return { ok: false, error: 'Access Key ID and Secret Access Key are required.' };
    }
    return {
      ok: true,
      payload: {
        accessKeyId: draft.accessKeyId.trim(),
        secretAccessKey: draft.secretAccessKey.trim(),
        ...(draft.sessionToken.trim() ? { sessionToken: draft.sessionToken.trim() } : {}),
        ...(draft.region.trim() ? { region: draft.region.trim() } : {}),
        ...(draft.endpointUrl.trim() ? { endpointUrl: draft.endpointUrl.trim() } : {})
      }
    };
  }
  if (kind === 'ssh_key') {
    if (!draft.privateKeyPem.trim() || !draft.username.trim()) {
      return { ok: false, error: 'SSH Private Key PEM and username are required.' };
    }
    const port = Number.parseInt(draft.defaultPort, 10);
    return {
      ok: true,
      payload: {
        privateKeyPem: draft.privateKeyPem.trim(),
        username: draft.username.trim(),
        ...(draft.sshPassphrase ? { passphrase: draft.sshPassphrase } : {}),
        ...(Number.isFinite(port) && port > 0 && port <= 65535 ? { defaultPort: port } : {}),
        ...(draft.knownHostsEntry.trim() ? { knownHostsEntry: draft.knownHostsEntry.trim() } : {})
      }
    };
  }
  if (kind === 'token') {
    if (!draft.token.trim()) return { ok: false, error: 'Token value is required.' };
    const scopes = parseChipList(draft.scopesRaw);
    return {
      ok: true,
      payload: {
        token: draft.token.trim(),
        tokenType: draft.tokenType,
        ...(scopes.length > 0 ? { scopes } : {})
      }
    };
  }
  if (kind === 'api_key') {
    if (!draft.apiKey.trim()) return { ok: false, error: 'API Key value is required.' };
    return {
      ok: true,
      payload: {
        apiKey: draft.apiKey.trim(),
        ...(draft.headerName.trim() ? { headerName: draft.headerName.trim() } : {}),
        ...(draft.prefix.trim() ? { prefix: draft.prefix.trim() } : {}),
        ...(draft.baseUrl.trim() ? { baseUrl: draft.baseUrl.trim() } : {})
      }
    };
  }
  if (kind === 'username_password') {
    if (!draft.username.trim() || !draft.password) {
      return { ok: false, error: 'Username and password are required.' };
    }
    return {
      ok: true,
      payload: {
        username: draft.username.trim(),
        password: draft.password,
        ...(draft.domain.trim() ? { domain: draft.domain.trim() } : {}),
        ...(draft.service.trim() ? { service: draft.service.trim() } : {})
      }
    };
  }
  if (kind === 'kubeconfig') {
    if (!draft.kubeconfigYaml.trim()) return { ok: false, error: 'Kubeconfig YAML content is required.' };
    return {
      ok: true,
      payload: {
        kubeconfigYaml: draft.kubeconfigYaml.trim(),
        ...(draft.defaultContext.trim() ? { defaultContext: draft.defaultContext.trim() } : {}),
        ...(draft.defaultNamespace.trim() ? { defaultNamespace: draft.defaultNamespace.trim() } : {})
      }
    };
  }
  if (!draft.secretValue.trim()) return { ok: false, error: 'Secret value is required.' };
  return {
    ok: true,
    payload: {
      value: draft.secretValue.trim(),
      ...(draft.envVarName.trim() ? { envVarName: draft.envVarName.trim() } : {}),
      ...(draft.notes.trim() ? { notes: draft.notes.trim() } : {})
    }
  };
}

export function formatVaultTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function formatCountdownSeconds(expiresAt: string, nowMs: number): string {
  const exp = Date.parse(expiresAt);
  if (Number.isNaN(exp)) return '--';
  const remainingSec = Math.max(0, Math.ceil((exp - nowMs) / 1000));
  if (remainingSec === 0) return 'Expired';
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`;
}

export function approvalBadgeClass(mode: WebVaultApprovalMode): string {
  if (mode === 'always_allow') return 'badge-status badge-status-success';
  if (mode === 'always_ask') return 'badge-status badge-status-warning';
  return 'badge-status badge-status-info';
}

export function decisionBadgeClass(decision: WebVaultAuditDecision): string {
  if (decision === 'allowed') return 'badge-status badge-status-success';
  if (decision === 'hitl_rejected') return 'badge-status badge-status-warning';
  return 'badge-status badge-status-danger';
}
