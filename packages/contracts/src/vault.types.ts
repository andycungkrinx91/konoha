/**
 * Shared runtime-free contracts for the Konoha Credentials Vault (Phase 2).
 *
 * Strictly types and interfaces only (ADR-0002 / tests/test_contracts_ports.ts).
 */

export type VaultCredentialKind =
  | 'ak_sk'
  | 'ssh_key'
  | 'token'
  | 'api_key'
  | 'username_password'
  | 'kubeconfig'
  | 'secret';

export type VaultApprovalMode = 'always_allow' | 'policy' | 'always_ask';

export type VaultKeyProviderMode = 'passphrase' | 'os_keychain' | 'sidecar';

export type VaultAuditDecision = 'allowed' | 'denied' | 'hitl_rejected' | 'error';

export type VaultBrokerTool =
  | 'ssh'
  | 'scp'
  | 'sftp'
  | 'rsync'
  | 'kubectl'
  | 'helm'
  | 'aws'
  | 'terraform'
  | 's3'
  | 'http'
  | 'curl'
  | 'gh'
  | 'psql'
  | 'mysql'
  | 'docker'
  | 'custom';

export interface VaultAkSkPayload {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  region?: string;
  endpointUrl?: string;
}

export interface VaultSshKeyPayload {
  privateKeyPem: string;
  passphrase?: string;
  username: string;
  defaultPort?: number;
  knownHostsEntry?: string;
}

export interface VaultTokenPayload {
  token: string;
  tokenType?: 'bearer' | 'pat' | 'oauth';
  scopes?: string[];
}

export interface VaultApiKeyPayload {
  apiKey: string;
  headerName?: string;
  prefix?: string;
  baseUrl?: string;
}

export interface VaultUsernamePasswordPayload {
  username: string;
  password: string;
  domain?: string;
  service?: string;
}

export interface VaultKubeconfigPayload {
  kubeconfigYaml: string;
  defaultContext?: string;
  defaultNamespace?: string;
}

export interface VaultGenericSecretPayload {
  value: string;
  envVarName?: string;
  notes?: string;
}

export interface VaultSecretPayloadByKind {
  ak_sk: VaultAkSkPayload;
  ssh_key: VaultSshKeyPayload;
  token: VaultTokenPayload;
  api_key: VaultApiKeyPayload;
  username_password: VaultUsernamePasswordPayload;
  kubeconfig: VaultKubeconfigPayload;
  secret: VaultGenericSecretPayload;
}

export type VaultSecretPayload = VaultSecretPayloadByKind[VaultCredentialKind];

export type VaultTaggedSecretPayload =
  | { kind: 'ak_sk'; payload: VaultAkSkPayload }
  | { kind: 'ssh_key'; payload: VaultSshKeyPayload }
  | { kind: 'token'; payload: VaultTokenPayload }
  | { kind: 'api_key'; payload: VaultApiKeyPayload }
  | { kind: 'username_password'; payload: VaultUsernamePasswordPayload }
  | { kind: 'kubeconfig'; payload: VaultKubeconfigPayload }
  | { kind: 'secret'; payload: VaultGenericSecretPayload };

/** Strictly non-secret metadata safe for UI, MCP list responses, and audit logs. */
export interface VaultCredentialMetadata {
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

/** Public credential descriptor with zero secret fields. */
export interface VaultCredentialMeta {
  id: string;
  name: string;
  kind: VaultCredentialKind;
  description: string;
  metadata: VaultCredentialMetadata;
  keyVersion: number;
  approvalMode: VaultApprovalMode;
  allowedHosts: string[];
  allowedTools: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VaultPolicyRule {
  id: string;
  credentialName: string;
  toolName: string;
  commandPattern: string;
  requireHitl: boolean;
  maxTtlSeconds: number;
  createdAt: string;
  updatedAt: string;
}

export interface VaultPolicyRuleInput {
  id?: string;
  toolName: string;
  commandPattern?: string;
  requireHitl?: boolean;
  maxTtlSeconds?: number;
}

export interface VaultRunRequest {
  credentialName: string;
  tool: VaultBrokerTool | string;
  args?: string[];
  targetHost?: string;
  cwd?: string;
  timeoutMs?: number;
  stdin?: string;
  envOverrides?: Record<string, string>;
  httpMethod?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  httpPath?: string;
  httpHeaders?: Record<string, string>;
  httpBody?: string;
  actorClient?: string;
  actorAgent?: string;
  sessionId?: string;
  approvedHitl?: boolean;
}

export interface VaultRunResult {
  ok: boolean;
  decision: VaultAuditDecision;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  redactionHits: number;
  durationMs: number;
  auditId?: string;
  requiresHitl?: boolean;
  hitlPrompt?: string;
  error?: string;
}

export interface VaultAuditEntry {
  id: string;
  timestamp: string;
  credentialName: string;
  kind: VaultCredentialKind | '';
  toolName: string;
  targetHost: string;
  commandSummary: string;
  actorClient: string;
  actorAgent: string;
  sessionId: string;
  decision: VaultAuditDecision;
  exitCode: number | null;
  redactionHits: number;
  errorSummary: string;
}

export interface VaultStatus {
  mode: VaultKeyProviderMode;
  locked: boolean;
  initialized: boolean;
  credentialCount: number;
  policyCount: number;
  auditCount: number;
  lockExpiresAt: string | null;
  ttlMs: number | null;
  keychainAvailable: boolean;
}

export interface VaultCreateInput<K extends VaultCredentialKind = VaultCredentialKind> {
  name: string;
  kind: K;
  payload: VaultSecretPayloadByKind[K];
  description?: string;
  approvalMode?: VaultApprovalMode;
  allowedHosts?: string[];
  allowedTools?: string[];
  expiresAt?: string | null;
  policies?: VaultPolicyRuleInput[];
}

export interface VaultUpdateInput {
  description?: string;
  approvalMode?: VaultApprovalMode;
  allowedHosts?: string[];
  allowedTools?: string[];
  expiresAt?: string | null;
  policies?: VaultPolicyRuleInput[];
}
