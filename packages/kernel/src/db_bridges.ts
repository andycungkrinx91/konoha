#!/usr/bin/env node
/**
 * Bridge storage management for Konoha via SQLite (skills.db)
 * using the node:sqlite driver.
 */

'use strict';

import fs = require('fs');
import path = require('path');
import os = require('os');
import url = require('url');
import configAccess = require('./config_access.js');
import db = require('./db.js');
import vault = require('./crypto_vault.js');
import vaultSidecars = require('./vault_sidecars.js');
import type Database = require('./sqlite_driver.js');

type Statement = ReturnType<Database['prepare']>;

interface BridgeInput {
  name?: string;
  provider?: string;
  port?: number | string;
  enabled?: boolean | number;
  targetUrl?: string | null;
  target_url?: string | null;
  apiKey?: string | null;
  api_key?: string | null;
  supportsStreamUsage?: boolean | number | string | null;
  supports_stream_usage?: boolean | number | string | null;
}

interface BridgeRecord {
  name: string;
  port: number;
  provider: string;
  enabled: boolean;
  targetUrl?: string;
  apiKey?: string | null;
  supportsStreamUsage?: boolean;
}

interface BridgesEncryptionMigrationResult {
  migrated: number;
  backedUp: boolean;
  backupPath?: string;
}

const BRIDGES_JSON_PATH = path.normalize(path.join(os.homedir(), '.konoha', 'bridges.json'));
const DEFAULT_BRIDGES: BridgeInput[] = [];
const EXTERNAL_ANTIGRAVITY_PROVIDER = 'antigravity-extension';
const EXTERNAL_ANTIGRAVITY_PORT = Number(configAccess.getConfigValue('bridge_port'));
const EXTERNAL_ANTIGRAVITY_URL = `http://127.0.0.1:${EXTERNAL_ANTIGRAVITY_PORT}`;

function getDbConnection(dbPath: string | null = null): Database {
  const target = dbPath !== null ? dbPath : db.DB_PATH;
  const conn = db.getConnection(target, false);
  (db.ensureSchema || db.setupSchema)(conn);
  return conn;
}

function decryptApiKey(rawKey: string | null | undefined): string | null {
  if (!rawKey) return null;
  if (!vault.isEncrypted(rawKey)) {
    return rawKey;
  }
  const decrypted = vault.decryptSecret(rawKey);
  if (!decrypted && rawKey) {
    throw new Error('Crypto vault key unavailable or corrupted: failed to decrypt bridge api_key');
  }
  return decrypted;
}

function encryptApiKey(rawKey: string | null | undefined): string | null {
  if (!rawKey) return null;
  // Delegate encrypted inputs to encryptSecret so legacy v1 / fixed-salt envelopes lazy-migrate on write.
  const encrypted = vault.encryptSecret(rawKey);
  if (!encrypted) {
    throw new Error('Crypto vault key unavailable: failed to encrypt bridge api_key');
  }
  return encrypted;
}

function _loadBridgesToInsert(): BridgeInput[] {
  if (!fs.existsSync(BRIDGES_JSON_PATH)) return DEFAULT_BRIDGES;
  try {
    const data: unknown = JSON.parse(fs.readFileSync(BRIDGES_JSON_PATH, 'utf-8'));
    return Array.isArray(data) && data.length > 0 ? (data as BridgeInput[]) : DEFAULT_BRIDGES;
  } catch (_) {
    return DEFAULT_BRIDGES;
  }
}

function _isValidTargetUrl(targetUrl: string): boolean {
  try {
    const parsed = new url.URL(targetUrl);
    return parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname);
  } catch (_) {
    return false;
  }
}

function _parseStreamUsage(value: unknown): boolean | null {
  if (value === undefined || value === '' || value === null) return null;
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return value === 1;
  const text = String(value).trim().toLowerCase();
  if (text === 'always' || text === 'true' || text === '1' || text === 'on' || text === 'yes') return true;
  if (text === 'never' || text === 'false' || text === '0' || text === 'off' || text === 'no') return false;
  return null;
}

function _insertSingleBridgeRow(stmt: Statement, b: BridgeInput): void {
  const name = b.name;
  if (!name) return;
  const provider = b.provider || 'openai';
  const isExternalAntigravity = provider === EXTERNAL_ANTIGRAVITY_PROVIDER;
  const defaultPort = isExternalAntigravity ? EXTERNAL_ANTIGRAVITY_PORT : 11435;
  const port = parseInt(String(b.port !== undefined ? b.port : defaultPort), 10);
  if (isExternalAntigravity && port !== EXTERNAL_ANTIGRAVITY_PORT) {
    return;
  }
  const enabledDefault = !isExternalAntigravity;
  const enabled = (b.enabled !== undefined ? b.enabled : enabledDefault) ? 1 : 0;
  let targetUrl = b.targetUrl || b.target_url || null;
  if (isExternalAntigravity && !targetUrl) {
    targetUrl = EXTERNAL_ANTIGRAVITY_URL;
  }
  if (isExternalAntigravity && targetUrl && !_isValidTargetUrl(targetUrl)) {
    return;
  }
  const rawKey = b.apiKey || b.api_key || null;
  const apiKey = encryptApiKey(rawKey);
  const streamUsage = _parseStreamUsage(
    b.supportsStreamUsage !== undefined ? b.supportsStreamUsage : b.supports_stream_usage
  );
  stmt.run(name, port, provider, enabled, targetUrl, apiKey, streamUsage === null ? null : (streamUsage ? 1 : 0));
}

function autoMigrateJsonIfNeeded(conn: Database): void {
  const row = conn.prepare('SELECT COUNT(*) as cnt FROM bridges').get();
  if (row && Number(row.cnt || 0) > 0) {
    return;
  }

  const bridgesToInsert = _loadBridgesToInsert();
  const stmt = conn.prepare(`
    INSERT OR REPLACE INTO bridges (name, port, provider, enabled, target_url, api_key, supports_stream_usage)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  for (const b of bridgesToInsert) {
    _insertSingleBridgeRow(stmt, b);
  }
}

/**
 * Lists all configured bridges with decrypted API keys.
 */
function listBridges(dbPath: string | null = null): BridgeRecord[] {
  const conn = getDbConnection(dbPath);
  try {
    autoMigrateJsonIfNeeded(conn);
    const rows = conn.prepare(
      'SELECT name, port, provider, enabled, target_url, api_key, supports_stream_usage FROM bridges'
    ).all();
    const result: BridgeRecord[] = [];
    for (const r of rows) {
      const item: BridgeRecord = {
        name: String(r.name || ''),
        port: Number(r.port || 0),
        provider: String(r.provider || 'openai'),
        enabled: Boolean(r.enabled)
      };
      if (typeof r.target_url === 'string' && r.target_url) {
        item.targetUrl = r.target_url;
      }
      if (typeof r.api_key === 'string' && r.api_key) {
        item.apiKey = decryptApiKey(r.api_key);
      }
      if (r.supports_stream_usage !== null && r.supports_stream_usage !== undefined) {
        item.supportsStreamUsage = Boolean(r.supports_stream_usage);
      }
      result.push(item);
    }
    return result;
  } finally {
    conn.close();
  }
}

/**
 * Inserts or updates a bridge configuration in SQLite.
 */
function upsertBridge(bridgeDict: BridgeInput, dbPath: string | null = null): void {
  const conn = getDbConnection(dbPath);
  try {
    const name = bridgeDict.name;
    if (!name) {
      throw new Error('Bridge name is required');
    }
    const existingRow = conn.prepare(
      'SELECT port, provider, enabled, target_url, api_key, supports_stream_usage FROM bridges WHERE name = ?'
    ).get(name) as Record<string, unknown> | undefined;
    const provider = bridgeDict.provider || (typeof existingRow?.provider === 'string' && existingRow.provider) || 'openai';
    const isExternalAntigravity = provider === EXTERNAL_ANTIGRAVITY_PROVIDER;
    const defaultPort = isExternalAntigravity ? EXTERNAL_ANTIGRAVITY_PORT : 11435;
    const rawPort = bridgeDict.port !== undefined
      ? bridgeDict.port
      : (typeof existingRow?.port === 'number' ? existingRow.port : defaultPort);
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid bridge port: ${String(rawPort)}`);
    }
    if (isExternalAntigravity && port !== EXTERNAL_ANTIGRAVITY_PORT) {
      throw new Error(`${EXTERNAL_ANTIGRAVITY_PROVIDER} must use port ${EXTERNAL_ANTIGRAVITY_PORT}`);
    }
    const enabledDefault = existingRow ? Boolean(existingRow.enabled) : !isExternalAntigravity;
    const enabled = (bridgeDict.enabled !== undefined ? bridgeDict.enabled : enabledDefault) ? 1 : 0;
    const hasExplicitTarget = bridgeDict.targetUrl !== undefined || bridgeDict.target_url !== undefined;
    let targetUrl = hasExplicitTarget
      ? (bridgeDict.targetUrl || bridgeDict.target_url || null)
      : (typeof existingRow?.target_url === 'string' ? existingRow.target_url : null);
    if (isExternalAntigravity && !targetUrl) {
      targetUrl = EXTERNAL_ANTIGRAVITY_URL;
    }
    if (isExternalAntigravity && targetUrl) {
      const parsed = new url.URL(targetUrl);
      if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname)) {
        throw new Error(`${EXTERNAL_ANTIGRAVITY_PROVIDER} targetUrl must be a loopback http URL`);
      }
    }
    const hasExplicitKey = bridgeDict.apiKey !== undefined || bridgeDict.api_key !== undefined;
    const rawKey = bridgeDict.apiKey ?? bridgeDict.api_key;
    const apiKey = hasExplicitKey
      ? encryptApiKey(rawKey)
      : (typeof existingRow?.api_key === 'string' && existingRow.api_key ? encryptApiKey(existingRow.api_key) : null);
    const streamUsage = _parseStreamUsage(
      bridgeDict.supportsStreamUsage !== undefined ? bridgeDict.supportsStreamUsage : bridgeDict.supports_stream_usage
    );
    // A partial upsert (nothing said about stream usage) must not silently
    // reset an operator's override: absence means "leave it as stored".
    const storedStreamUsage = streamUsage === null
      ? (existingRow && typeof existingRow.supports_stream_usage === 'number' ? existingRow.supports_stream_usage : null)
      : (streamUsage ? 1 : 0);

    conn.prepare(`
      INSERT OR REPLACE INTO bridges (name, port, provider, enabled, target_url, api_key, supports_stream_usage)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(name, port, provider, enabled, targetUrl, apiKey, storedStreamUsage);
  } finally {
    conn.close();
  }
}

function _chmodBestEffort(filePath: string): void {
  try {
    fs.chmodSync(filePath, 0o600);
  } catch (_) {
    /* intentional best-effort chmod */
  }
}

/**
 * Encrypts legacy plaintext bridge API keys in SQLite after creating a backup.
 */
function migrateBridgesEncryption(dbPath: string | null = null): BridgesEncryptionMigrationResult {
  const target = dbPath !== null ? dbPath : db.DB_PATH;
  if (!fs.existsSync(target)) {
    return { migrated: 0, backedUp: false };
  }

  _chmodBestEffort(target);
  try {
    const keyPath = typeof vault.getKeyFilePath === 'function'
      ? vault.getKeyFilePath()
      : path.join(path.dirname(target), '.vault_key');
    if (fs.existsSync(keyPath)) {
      _chmodBestEffort(keyPath);
    }
    const saltPath = typeof vault.getSaltFilePath === 'function'
      ? vault.getSaltFilePath()
      : path.join(path.dirname(target), '.vault_salt');
    if (fs.existsSync(saltPath)) {
      _chmodBestEffort(saltPath);
    }
  } catch (_) {
    /* intentional best-effort chmod */
  }

  const conn = getDbConnection(target);
  try {
    const unencryptedRows = conn.prepare(`
      SELECT name, api_key FROM bridges
      WHERE api_key IS NOT NULL AND api_key != '' AND api_key NOT LIKE 'enc:v%'
    `).all();

    if (unencryptedRows.length === 0) {
      return { migrated: 0, backedUp: false };
    }

    const backupDir = path.dirname(target);
    const backupName = `${path.basename(target)}.backup.${Date.now()}`;
    const backupPath = path.join(backupDir, backupName);
    try {
      conn.prepare('VACUUM INTO ?').run(backupPath);
      _chmodBestEffort(backupPath);
      vaultSidecars.backupVaultSidecars(target, backupPath);
    } catch (err) {
      throw new Error(
        `Failed to create database backup before bridges migration: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const updateStmt = conn.prepare('UPDATE bridges SET api_key = ? WHERE name = ?');
    const tx = conn.transaction(() => {
      for (const row of unencryptedRows) {
        const encrypted = encryptApiKey(typeof row.api_key === 'string' ? row.api_key : '');
        updateStmt.run(encrypted, String(row.name || ''));
      }
    });
    tx();

    return { migrated: unencryptedRows.length, backedUp: true, backupPath };
  } finally {
    conn.close();
  }
}

function deleteBridge(name: string, dbPath: string | null = null): void {
  const conn = getDbConnection(dbPath);
  try {
    conn.prepare('DELETE FROM bridges WHERE name = ?').run(name);
  } finally {
    conn.close();
  }
}

function setEnabled(name: string, enabledBool: boolean, dbPath: string | null = null): void {
  const conn = getDbConnection(dbPath);
  try {
    conn.prepare('UPDATE bridges SET enabled = ? WHERE name = ?').run(enabledBool ? 1 : 0, name);
  } finally {
    conn.close();
  }
}

/**
 * Set a saved bridge's `stream_options.include_usage` override.
 * `null`/`'auto'` clears it, handing the decision back to the provider allowlist.
 */
function setStreamUsage(name: string, value: unknown, dbPath: string | null = null): number | null {
  const parsed = _parseStreamUsage(value);
  const stored = parsed === null ? null : (parsed ? 1 : 0);
  const conn = getDbConnection(dbPath);
  try {
    const info = conn.prepare('UPDATE bridges SET supports_stream_usage = ? WHERE name = ?').run(stored, name);
    if (!info.changes) {
      throw new Error(`Bridge "${name}" not found`);
    }
    return stored;
  } finally {
    conn.close();
  }
}

function _isCallerMcpSubprocess(): boolean {
  if (process.env.KONOHA_DAEMON === 'true') return false;
  try {
    const ppid = process.ppid;
    if (fs.existsSync(`/proc/${ppid}/cmdline`)) {
      const pcmd = fs.readFileSync(`/proc/${ppid}/cmdline`, 'utf8');
      return pcmd.includes('file_tools_mcp.js');
    }
  } catch (_) {
    /* non-fatal */
  }
  return false;
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log(JSON.stringify(listBridges()));
    return;
  }

  const cmd = args[0];
  if (cmd === '--list' || cmd === 'list') {
    if (_isCallerMcpSubprocess()) {
      console.log('[]');
      return;
    }
    console.log(JSON.stringify(listBridges()));
  } else if (cmd === '--upsert' || cmd === 'upsert') {
    if (args.length < 2) process.exit(1);
    const b = JSON.parse(args[1]) as BridgeInput;
    upsertBridge(b);
    console.log(JSON.stringify({ ok: true }));
  } else if (cmd === '--delete' || cmd === 'delete') {
    if (args.length < 2) process.exit(1);
    deleteBridge(args[1]);
    console.log(JSON.stringify({ ok: true }));
  } else if (cmd === '--enable' || cmd === 'enable') {
    if (args.length < 2) process.exit(1);
    setEnabled(args[1], true);
    console.log(JSON.stringify({ ok: true }));
  } else if (cmd === '--disable' || cmd === 'disable') {
    if (args.length < 2) process.exit(1);
    setEnabled(args[1], false);
    console.log(JSON.stringify({ ok: true }));
  } else {
    console.log(JSON.stringify(listBridges()));
  }
}

const isCliEntrypoint = require.main === module
  || Boolean(require.main && /[\\/]db_bridges\.js$/.test(require.main.filename));
if (isCliEntrypoint) {
  main();
}

export = {
  listBridges,
  list_bridges: listBridges,
  upsertBridge,
  upsert_bridge: upsertBridge,
  deleteBridge,
  delete_bridge: deleteBridge,
  setEnabled,
  set_enabled: setEnabled,
  setStreamUsage,
  set_stream_usage: setStreamUsage,
  autoMigrateJsonIfNeeded,
  auto_migrate_json_if_needed: autoMigrateJsonIfNeeded,
  getDbConnection,
  get_db_connection: getDbConnection,
  migrateBridgesEncryption,
  migrate_bridges_encryption: migrateBridgesEncryption
};
