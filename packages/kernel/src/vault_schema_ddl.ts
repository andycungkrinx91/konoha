/**
 * Schema v12 DDL — Konoha Credentials Vault (`vault_credentials`, `vault_policies`, `vault_audit`).
 */

'use strict';

import type { SqliteExecConnectionLike } from './chunin_knowledge_ddl.js';

export const VAULT_SCHEMA_TABLES = [
  'vault_credentials',
  'vault_policies',
  'vault_audit'
] as const;

export const VAULT_V12_DDL = `
  CREATE TABLE IF NOT EXISTS vault_credentials (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK(kind IN ('ak_sk','ssh_key','token','api_key','username_password','kubeconfig','secret')),
    description TEXT NOT NULL DEFAULT '',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    payload_enc TEXT NOT NULL,
    key_version INTEGER NOT NULL DEFAULT 1,
    approval_mode TEXT NOT NULL DEFAULT 'policy' CHECK(approval_mode IN ('always_allow','policy','always_ask')),
    allowed_hosts_json TEXT NOT NULL DEFAULT '[]',
    allowed_tools_json TEXT NOT NULL DEFAULT '[]',
    expires_at TEXT,
    last_used_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_vault_credentials_kind
    ON vault_credentials(kind);

  CREATE TABLE IF NOT EXISTS vault_policies (
    id TEXT PRIMARY KEY,
    credential_name TEXT NOT NULL REFERENCES vault_credentials(name) ON DELETE CASCADE,
    tool_name TEXT NOT NULL,
    command_pattern TEXT NOT NULL DEFAULT '*',
    require_hitl INTEGER NOT NULL DEFAULT 0,
    max_ttl_seconds INTEGER NOT NULL DEFAULT 300,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_vault_policies_cred
    ON vault_policies(credential_name);

  CREATE TABLE IF NOT EXISTS vault_audit (
    id TEXT PRIMARY KEY,
    timestamp TEXT NOT NULL,
    credential_name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT '',
    tool_name TEXT NOT NULL,
    target_host TEXT NOT NULL DEFAULT '',
    command_summary TEXT NOT NULL DEFAULT '',
    actor_client TEXT NOT NULL DEFAULT '',
    actor_agent TEXT NOT NULL DEFAULT '',
    session_id TEXT NOT NULL DEFAULT '',
    decision TEXT NOT NULL CHECK(decision IN ('allowed','denied','hitl_rejected','error')),
    exit_code INTEGER,
    redaction_hits INTEGER NOT NULL DEFAULT 0,
    error_summary TEXT NOT NULL DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS idx_vault_audit_timestamp
    ON vault_audit(timestamp);

  CREATE INDEX IF NOT EXISTS idx_vault_audit_cred
    ON vault_audit(credential_name);
`;

export function applyVaultSchema(conn: SqliteExecConnectionLike): void {
  conn.exec(VAULT_V12_DDL);
}
