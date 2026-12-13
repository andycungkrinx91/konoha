/**
 * Single-source vault perimeter constants shared across @konoha/primitives,
 * CLI, hooks, Codex execpolicy, and verification suites.
 *
 * Layer: primitives (ADR-0001) — pure constants, zero runtime dependencies.
 */

export const VAULT_HARNESS_CLIENTS = [
  'antigravity',
  'cursor',
  'claudecode',
  'commandcode',
  'opencode',
  'pi',
  'omp',
  'codex'
] as const;

export const VAULT_CLI_ALLOWED_ACTIONS = [
  'list',
  'ls',
  'doctor',
  'lock',
  'audit',
  'status',
  'help',
  'run'
] as const;

export const VAULT_CLI_BLOCKED_ACTIONS = [
  'view',
  'reveal',
  'export',
  'dump',
  'unlock',
  'rekey',
  'policy',
  'import',
  'add',
  'set',
  'rotate',
  'delete',
  'rm',
  'remove',
  'init'
] as const;

export const VAULT_CLI_MUTATING_ACTIONS = [
  'add',
  'delete',
  'import',
  'rotate',
  'rekey',
  'unlock',
  'policy'
] as const;

export const VAULT_CI_BLOCK_ENV_VARS = [
  'CI',
  'KONOHA_NON_INTERACTIVE'
] as const;

export const VAULT_AGENT_BLOCK_ENV_VARS = [
  'KONOHA_MANAGED_CONTEXT',
  'KONOHA_IS_CHILD_WORKER',
  'KONOHA_TASK_ID',
  'KONOHA_ACTIVE_SESSION',
  'KONOHA_AGENT',
  'KONOHA_CLIENT',
  'ACTIVE_CLIENT',
  'CLAUDECODE',
  'CODEX_SANDBOX'
] as const;

export const VAULT_DOT_PROTECTED_FILENAMES = [
  '.vault_key',
  '.vault_key.dpapi',
  '.vault_passphrase.json',
  '.vault_key_mode.json',
  '.vault_key.bak',
  '.vault_passphrase.json.bak',
  '.vault_salt'
] as const;
