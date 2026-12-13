import { apiRequest } from '../../api.ts';

export type WebVaultCredentialKind =
  | 'ak_sk'
  | 'ssh_key'
  | 'token'
  | 'api_key'
  | 'username_password'
  | 'kubeconfig'
  | 'secret';

export type WebVaultApprovalMode = 'always_allow' | 'policy' | 'always_ask';
export type WebVaultKeyProviderMode = 'passphrase' | 'os_keychain' | 'sidecar';
export type WebVaultAuditDecision = 'allowed' | 'denied' | 'hitl_rejected' | 'error';
export type VaultImportSource = 'ssh' | 'kubeconfig' | 'aws';

interface WebVaultCredentialMetadata {
  username?: string;
  port?: number;
  region?: string;
  fingerprint?: string;
  headerName?: string;
  baseUrl?: string;
  defaultContext?: string;
  defaultNamespace?: string;
  envVarName?: string;
  tokenType?: 'bearer' | 'pat' | 'oauth';
  endpointUrl?: string;
  domain?: string;
  service?: string;
}

export interface WebVaultCredentialMeta {
  id: string;
  name: string;
  kind: WebVaultCredentialKind;
  description: string;
  metadata: WebVaultCredentialMetadata;
  keyVersion: number;
  approvalMode: WebVaultApprovalMode;
  allowedHosts: string[];
  allowedTools: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface WebVaultPolicyRule {
  id: string;
  credentialName: string;
  toolName: string;
  commandPattern: string;
  requireHitl: boolean;
  maxTtlSeconds: number;
  createdAt: string;
  updatedAt: string;
}

export interface WebVaultPolicyRuleInput {
  id?: string;
  toolName: string;
  commandPattern?: string;
  requireHitl?: boolean;
  maxTtlSeconds?: number;
}

export interface WebVaultAuditEntry {
  id: string;
  timestamp: string;
  credentialName: string;
  kind: WebVaultCredentialKind | '';
  toolName: string;
  targetHost: string;
  commandSummary: string;
  actorClient: string;
  actorAgent: string;
  sessionId: string;
  decision: WebVaultAuditDecision;
  exitCode: number | null;
  redactionHits: number;
  errorSummary: string;
}

export interface VaultPendingHitl {
  id: string;
  credentialName: string;
  kind: WebVaultCredentialKind | string;
  tool: string;
  targetHost: string;
  commandSummary: string;
  reason?: string;
  createdAt: string;
  expiresAt: string;
}

export interface VaultStatusResponse {
  ok: boolean;
  mode: WebVaultKeyProviderMode;
  locked: boolean;
  initialized: boolean;
  expiresAt: string | null;
  credentialsCount: number;
  auditCount: number;
  pendingHitlCount: number;
}

interface VaultCredentialsListResponse {
  ok: boolean;
  locked: boolean;
  credentials: WebVaultCredentialMeta[];
}

interface VaultCredentialDetailResponse {
  ok: boolean;
  credential: WebVaultCredentialMeta;
  policies: WebVaultPolicyRule[];
}

interface VaultCreateRequest {
  name: string;
  kind: WebVaultCredentialKind;
  description?: string;
  payload: Record<string, unknown>;
  approvalMode?: WebVaultApprovalMode;
  allowedHosts?: string[];
  allowedTools?: string[];
  expiresAt?: string | null;
  policies?: WebVaultPolicyRuleInput[];
}

interface VaultImportRequest {
  source: VaultImportSource;
  name: string;
  rawContent?: string;
  filePath?: string;
  username?: string;
  allowedHosts?: string[];
  allowedTools?: string[];
  approvalMode?: WebVaultApprovalMode;
  expiresAt?: string | null;
  description?: string;
}

interface VaultUpdateRequest {
  description?: string;
  approvalMode?: WebVaultApprovalMode;
  allowedHosts?: string[];
  allowedTools?: string[];
  expiresAt?: string | null;
  policies?: WebVaultPolicyRuleInput[];
  rotatePayload?: Record<string, unknown>;
}

export interface VaultHitlResolvedEvent {
  id: string;
  decision: 'approved' | 'rejected' | string;
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && String(value).trim() !== '') {
      qs.set(key, String(value).trim());
    }
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : '';
}

export const vaultApi = {
  getStatus(): Promise<VaultStatusResponse> {
    return apiRequest('/api/v1/vault/status', { method: 'GET' });
  },

  listCredentials(params: { kind?: string; host?: string; q?: string } = {}): Promise<VaultCredentialsListResponse> {
    return apiRequest(`/api/v1/vault/credentials${buildQuery(params)}`, { method: 'GET' });
  },

  getCredential(name: string): Promise<VaultCredentialDetailResponse> {
    return apiRequest(`/api/v1/vault/credentials/${encodeURIComponent(name)}`, { method: 'GET' });
  },

  createCredential(body: VaultCreateRequest): Promise<{ ok: boolean; credential: WebVaultCredentialMeta }> {
    return apiRequest('/api/v1/vault/credentials', { method: 'POST', body: JSON.stringify(body) });
  },

  importCredential(body: VaultImportRequest): Promise<{ ok: boolean; credential: WebVaultCredentialMeta }> {
    return apiRequest('/api/v1/vault/import', { method: 'POST', body: JSON.stringify(body) });
  },

  updateCredential(name: string, body: VaultUpdateRequest): Promise<VaultCredentialDetailResponse> {
    return apiRequest(`/api/v1/vault/credentials/${encodeURIComponent(name)}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    });
  },

  deleteCredential(name: string): Promise<{ ok: boolean; deleted: boolean; name: string }> {
    return apiRequest(`/api/v1/vault/credentials/${encodeURIComponent(name)}`, { method: 'DELETE' });
  },

  unlock(body: { passphrase: string; ttlMs?: number; initialize?: boolean }): Promise<{ ok: boolean; status: VaultStatusResponse }> {
    return apiRequest('/api/v1/vault/unlock', { method: 'POST', body: JSON.stringify(body) });
  },

  lock(): Promise<{ ok: boolean; status: VaultStatusResponse }> {
    return apiRequest('/api/v1/vault/lock', { method: 'POST', body: JSON.stringify({}) });
  },

  listAudit(params: { cred?: string; limit?: number } = {}): Promise<{ ok: boolean; entries: WebVaultAuditEntry[] }> {
    return apiRequest(`/api/v1/vault/audit${buildQuery({ cred: params.cred, limit: params.limit ?? 50 })}`, {
      method: 'GET'
    });
  },

  listPendingHitl(): Promise<{ ok: boolean; pending: VaultPendingHitl[] }> {
    return apiRequest('/api/v1/vault/hitl/pending', { method: 'GET' });
  },

  decideHitl(
    id: string,
    decision: 'approved' | 'rejected',
    reason?: string
  ): Promise<{ ok: boolean; id: string; decision: string }> {
    return apiRequest(`/api/v1/vault/hitl/${encodeURIComponent(id)}/decision`, {
      method: 'POST',
      body: JSON.stringify({ decision, ...(reason ? { reason } : {}) })
    });
  }
};
