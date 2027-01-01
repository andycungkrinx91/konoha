/**
 * @konoha/primitives — pure, zero-dependency leaf utilities.
 *
 * Layer: primitives (ADR-0001) — this package depends on nothing.
 */

export { parseYaml, stringifyYaml } from './yaml.js';
export type { YamlObject, YamlScalar, YamlValue } from './yaml.js';

export {
  DOT_VAULT_FILE_RE,
  KONOHA_VAULT_ENTRY_SOURCE,
  assertSafeRelativePath,
  hasPathTraversalSegment,
  isPathWithinRoot,
  isProtectedKonohaHomeRelative,
  isSecretFilePath,
  stripWinExtendedPrefix
} from './path_safety.js';

export { TRACKING_PARAM_RE, canonicalizeUrl } from './url_canonical.js';
export { extractCachedTokens, normalizeUsage } from './token_usage.js';
export type { TokenUsage } from './token_usage.js';
export { redactSecrets, redactPayloadKeys, scrubExactSecrets, zeroBuffer, zeroBuffers } from './secret_redaction.js';
export { hmacSha256Hex } from './hmac_sha256.js';
export { sanitizeResult } from './result_sanitizer.js';
export type {
  SanitizeFinding,
  SanitizeResultOptions,
  SanitizeOutcome
} from './result_sanitizer.js';
export { sanitizeToolResultFailClosed, runSanitizerSelfTest } from './result_sanitizer_fail_closed.js';
export type {
  FailClosedIncidentNotice,
  FailClosedSanitizeOptions,
  FailClosedSanitizeResult,
  SanitizerSelfTestResult
} from './result_sanitizer_fail_closed.js';
export {
  REDACTED_MARKER,
  REDACTED_PRIVATE_KEY_MARKER,
  REDACTED_PII_MARKER,
  isAlreadyRedactedPlaceholder,
  isBenignIdentifier,
  isSensitivePropertyKey,
  isPiiPropertyKey
} from './result_sanitizer_patterns.js';
export {
  CODE_SEARCH_CONSTRAINT,
  FILE_TOOLS_CONSTRAINT,
  buildCodeSearchPolicy,
  buildCodeSearchPolicyCompact,
  buildFileToolsPolicy,
  buildFileToolsPolicyCompact
} from './search_policy.js';
export { classifySemanticStatus, mergeSemanticStatuses } from './semantic_status.js';
export type { SemanticStatusInput } from './semantic_status.js';
export { WORKFLOW_PHASES, HITL_GATES, VALIDATION_EVIDENCE_PATTERN } from './workflow_constants.js';
export {
  checkCommandGuardrails,
  buildGuardrailCheckerSource,
  checkAlwaysOnSecretGuardrails,
  buildAlwaysOnSecretGuardrailSource,
  isAlwaysOnSecretFilePath,
  buildAlwaysOnSecretFileCheckerSource
} from './guardrails.js';
export { buildWorkflowHookHelperSource } from './workflow_hook_snippet.js';
export { buildPostToolSanitizerHelperSource } from './post_tool_hook_snippet.js';
export {
  checkNonReplaceableShellCommand,
  isPreSanitizedShellCommand,
  buildNonReplaceableShellGuardSource
} from './sensitive_shell_guard.js';
export type { SensitiveShellViolation } from './sensitive_shell_guard.js';
export type { GuardrailViolation } from './guardrails.js';
export { createTar, readTar } from './ustar.js';
export type { TarFileEntry } from './ustar.js';
export { ipv4ToInt, matchesIpv4Cidr, hostMatchesPattern } from './cidr.js';
export { parseStrictIso8601Ms } from './iso8601.js';
export {
  KUBECONFIG_SECRET_FIELD_RE,
  MIN_VAULT_SECRET_LENGTH,
  VAULT_AGENT_BLOCK_ENV_VARS,
  VAULT_CI_BLOCK_ENV_VARS,
  VAULT_CLI_ALLOWED_ACTIONS,
  VAULT_CLI_BLOCKED_ACTIONS,
  VAULT_CLI_MUTATING_ACTIONS,
  VAULT_DOT_PROTECTED_FILENAMES,
  VAULT_HARNESS_CLIENTS,
  inspectKubeconfigSecretFields
} from './vault_constants.js';
export type {
  KubeconfigSecretFieldEntry,
  KubeconfigSecretInspectionResult
} from './vault_constants.js';
export {
  FIXED_EMBED_TIMEOUT_SECONDS,
  FIXED_EMBED_TIMEOUT_MS,
  FIXED_MIGRATE_TIMEOUT_SECONDS,
  FIXED_MIGRATE_TIMEOUT_MS,
  FIXED_INSTALLER_TIMEOUT_SECONDS,
  FIXED_INSTALLER_TIMEOUT_MS,
  isTimeoutError,
  formatOperationTimeoutHandling
} from './timeout_constants.js';
export type {
  TimeoutOperationKind,
  OperationTimeoutHandlingInput
} from './timeout_constants.js';
export {
  KONOHA_GITHUB_REPO_URL,
  KONOHA_STAR_CTA_PREFIX,
  KONOHA_STAR_CTA_TEXT
} from './konoha_branding.js';
