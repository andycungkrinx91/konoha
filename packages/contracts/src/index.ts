/**
 * The contracts package: types only.
 *
 * Nothing here runs. There is no `require`, no I/O and no side effect, which is
 * what lets every layer import it in any direction without creating an edge that
 * ADR-0001 would have to forbid. `tests/test_contracts_ports.js` enforces both
 * halves of that: no runtime statements, and every declared port satisfied by a
 * real implementer.
 */

export type { SqlConnection, SqlStatement, DbPort } from './db.port';
export type { SkillRecord, SkillIndexPort } from './skill-index.port';
export type {
  GateLevel,
  TaskEvidence,
  SlopResult,
  TaskRecord,
  TaskStorePort
} from './task-store.port';
export type { GatePort } from './gate.port';
export type { ToolDefinition, ToolManifest, ToolRegistryPort } from './tool-registry.port';
export type { VfxThemeKind, ThrelteLightingPreset } from './yamanaka.types';
export type {
  VaultCredentialKind,
  VaultApprovalMode,
  VaultKeyProviderMode,
  VaultAuditDecision,
  VaultBrokerTool,
  VaultAkSkPayload,
  VaultSshKeyPayload,
  VaultTokenPayload,
  VaultApiKeyPayload,
  VaultUsernamePasswordPayload,
  VaultKubeconfigPayload,
  VaultGenericSecretPayload,
  VaultSecretPayloadByKind,
  VaultSecretPayload,
  VaultTaggedSecretPayload,
  VaultCredentialMetadata,
  VaultCredentialMeta,
  VaultPolicyRule,
  VaultPolicyRuleInput,
  VaultRunRequest,
  VaultRunResult,
  VaultAuditEntry,
  VaultStatus,
  VaultCreateInput,
  VaultUpdateInput
} from './vault.types.js';
export type {
  CveSeverityLevel,
  CveSourceKind,
  CveSearchMatchMode,
  CveRecordSummary,
  CveAffectedItem,
  CveCvssMetric,
  CveReferenceItem,
  CveProvenanceRecord,
  CveRecordDetail,
  CveSearchResultItem,
  CveSourceCheckpointView,
  CveIndexerJobView,
  CveStatusApiResponse,
  CveSearchApiResponse,
  CveDetailApiResponse,
  CveIndexerStatusApiResponse,
  CveIndexerActionApiResponse,
  CveLookupToolParams,
  CveLookupToolResponse
} from './cve.js';

/**
 * Machine-checkable description of one port.
 *
 * The member names live in `ports.json` so a CommonJS test can read them without
 * loading TypeScript, while the interfaces above stay the authoring surface.
 * Drift between the two is caught by the same test.
 */
export interface PortDescriptor {
  readonly name: string;
  /** Repo-relative path of the module that must satisfy this port. */
  readonly implementedBy: string;
  readonly functions: readonly string[];
  readonly objects: readonly string[];
}
