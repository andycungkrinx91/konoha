/**
 * Konoha Crypto Vault - AES-256-GCM Secret Encryption Layer
 * Provides authenticated symmetric encryption for sensitive credentials at rest (e.g. Telegram bot tokens, webhook secrets).
 */

'use strict';

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import { spawnSync } from 'child_process';
import { zeroBuffer, zeroBuffers } from '@konoha/primitives';
import {
  PREFIX_V3,
  buildVaultCredentialAad,
  decryptV3Envelope,
  encryptV3Envelope,
  type VaultAadCryptoOptions
} from './crypto_vault_v3.js';
import { swallow } from './swallowed_error.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const KEY_LENGTH = 32;
const SALT_LENGTH = 32;
const LEGACY_SALT = 'konoha-vault-salt-v1';
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };
const PREFIX_V1 = 'enc:v1:';
const PREFIX_V2 = 'enc:v2:';
const V2_INFO = 'konoha-vault-v2';

let cachedKey: Buffer | null = null;
let cachedKeyScope: string | null = null;
let cachedLegacyMasterKey: Buffer | null = null;
let cachedLegacyMasterInput: string | null = null;
const autoCreatedSecretPaths = new Set<string>();
const MEMORY_VAULT_KEY_DIR = path.join(os.tmpdir(), `konoha-vault-mem-${process.pid}`);

const SHARED_SECRET_TABLES = ['bridges', 'webhooks', 'telegram_config'] as const;
const KNOWN_SECRET_TABLES = ['vault_credentials', ...SHARED_SECRET_TABLES];
const NON_SECRET_CORPUS_TABLES = new Set([
  'skills',
  'skill_chunks',
  'code_chunks',
  'code_files',
  'chunin_knowledge',
  'chunin_sources',
  'persona_memories',
  'memories',
  'tool_calls',
  'audit_log'
]);
const ENCRYPTED_V2_ENVELOPE_RE = /\benc:v[23]:[0-9a-f]{32}:[0-9a-f]{24}:[0-9a-f]{32}:(?:[0-9a-f]{2})+\b/i;
const MAX_SCAN_FILE_BYTES = 16 * 1024 * 1024;

interface ParsedEnvelope {
  isV2: boolean;
  salt?: Buffer;
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

interface DecryptDetailedResult {
  plaintext: string;
  usedLegacySalt: boolean;
}

function _resolveRawDbPath(): string {
  const dbModule = require('./db') as { DB_PATH?: string };
  return dbModule.DB_PATH || path.join(os.homedir(), '.konoha', 'konoha.db');
}

function _isMemoryDbPath(dbPath: string): boolean {
  return dbPath === ':memory:' || dbPath.startsWith('file::memory:');
}

function getKeyFilePath(dbPath?: string): string {
  const rawDbPath = dbPath || _resolveRawDbPath();
  if (_isMemoryDbPath(rawDbPath)) {
    return path.join(MEMORY_VAULT_KEY_DIR, '.vault_key');
  }
  return path.join(path.dirname(rawDbPath), '.vault_key');
}

/** Return the per-install KDF salt path persisted next to `.vault_key`. */
function getSaltFilePath(dbPath?: string): string {
  return path.join(path.dirname(getKeyFilePath(dbPath)), '.vault_salt');
}

function restrictWindowsFileAcl(filePath: string): void {
  if (process.platform !== 'win32') return;
  try {
    const user = os.userInfo().username || process.env.USERNAME || '';
    if (!user) return;
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const icaclsBin = path.join(sysRoot, 'System32', 'icacls.exe');
    spawnSync(icaclsBin, [filePath, '/inheritance:r', '/grant:r', `${user}:(F)`], {
      shell: false,
      stdio: 'ignore'
    });
  } catch (err) {
    process.emitWarning(
      `konoha: failed to apply Windows ACL to ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
      'KonohaVaultWarning'
    );
  }
}

function _readValidatedHexSecretFile(filePath: string, byteLength: number, label: 'key' | 'salt'): Buffer {
  const expectedHexLength = byteLength * 2;
  let raw: string;
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Refusing symbolic link or non-regular ${label} file`);
    }
    raw = fs.readFileSync(filePath, 'utf8').trim();
  } catch (err) {
    throw new Error(`Crypto vault ${label} unavailable: failed to read ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (raw.length !== expectedHexLength || !/^[0-9a-fA-F]+$/.test(raw)) {
    throw new Error(`Crypto vault ${label} unavailable or corrupted: invalid ${label} format in ${filePath}`);
  }
  return Buffer.from(raw, 'hex');
}

function _hasValidEncryptedV2Value(text: string): boolean {
  return text.length >= 100
    && (text.includes(PREFIX_V2) || text.includes(PREFIX_V3))
    && ENCRYPTED_V2_ENVELOPE_RE.test(text);
}

function _containsEncryptedV2InJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 32 || value === null || value === undefined) return false;
  if (typeof value === 'string') {
    return _hasValidEncryptedV2Value(value);
  }
  if (Array.isArray(value)) {
    return value.some((item) => _containsEncryptedV2InJsonValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((entry) =>
      _containsEncryptedV2InJsonValue(entry, depth + 1)
    );
  }
  return false;
}

function _scanFileForPrefixV2(filePath: string): boolean {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size === 0 || stat.size > MAX_SCAN_FILE_BYTES) {
      return false;
    }
    const buf = fs.readFileSync(filePath);
    const hasPrefix = buf.includes(PREFIX_V2) || buf.includes(PREFIX_V3);
    return hasPrefix && ENCRYPTED_V2_ENVELOPE_RE.test(buf.toString('latin1'));
  } catch (err) {
    swallow(err, 'crypto_vault#scanFileForPrefixV2');
    return false;
  }
}

interface ReadonlyDbProbeConn {
  prepare(sql: string): { all(...p: unknown[]): unknown[]; get(...p: unknown[]): unknown };
  close(): void;
}

function _isReadableRegularFile(filePath: string, maxBytes?: number): boolean {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size === 0) return false;
    return maxBytes === undefined || stat.size <= maxBytes;
  } catch (err) {
    swallow(err, 'crypto_vault#isReadableRegularFile');
    return false;
  }
}

function _rowHasValidEncryptedV2(row: unknown): boolean {
  if (!row || typeof row !== 'object') return false;
  return Object.values(row as Record<string, unknown>).some(
    (value) => typeof value === 'string' && _hasValidEncryptedV2Value(value)
  );
}

function _tableContainsEncryptedV2(conn: ReadonlyDbProbeConn, tableName: string): boolean {
  const safeTable = `"${tableName.replace(/"/g, '""')}"`;
  const cols = conn.prepare(`PRAGMA table_info(${safeTable})`).all() as Array<{ name: string }>;
  if (!cols || cols.length === 0) return false;

  for (let i = 0; i < cols.length; i += 15) {
    const chunk = cols.slice(i, i + 15);
    const selectCols = chunk.map((col) => `"${col.name.replace(/"/g, '""')}"`).join(', ');
    const whereClause = chunk
      .map((col) => {
        const safeCol = `"${col.name.replace(/"/g, '""')}"`;
        return `(typeof(${safeCol}) = 'text' AND length(${safeCol}) >= 100 AND (instr(${safeCol}, ?) > 0 OR instr(${safeCol}, ?) > 0))`;
      })
      .join(' OR ');
    const params = chunk.flatMap(() => [PREFIX_V2, PREFIX_V3]);
    const rows = conn.prepare(`SELECT ${selectCols} FROM ${safeTable} WHERE ${whereClause} LIMIT 50`).all(...params);
    if (rows.some(_rowHasValidEncryptedV2)) return true;
  }
  return false;
}

function _findEncryptedV2InSqliteDb(rawDbPath: string): string | null {
  if (!rawDbPath || _isMemoryDbPath(rawDbPath) || !_isReadableRegularFile(rawDbPath)) {
    return null;
  }

  let conn: ReadonlyDbProbeConn | null = null;
  try {
    const SqliteDatabase = require('./sqlite_driver') as new (
      filename: string,
      opts?: { readonly?: boolean; fileMustExist?: boolean }
    ) => ReadonlyDbProbeConn;
    conn = new SqliteDatabase(rawDbPath, { readonly: true, fileMustExist: true });
    const rawTables = conn
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string; sql: string | null }>;

    const tableOrder = new Map(KNOWN_SECRET_TABLES.map((name, idx) => [name, idx]));
    const orderedTables = [...rawTables].sort((a, b) => {
      const rankA = tableOrder.get(a.name) ?? 999;
      const rankB = tableOrder.get(b.name) ?? 999;
      return rankA - rankB || a.name.localeCompare(b.name);
    });

    for (const table of orderedTables) {
      if (NON_SECRET_CORPUS_TABLES.has(table.name)) continue;
      if (table.sql && /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(table.sql)) continue;
      if (/_fts(?:_data|_idx|_content|_docsize|_config)?$/i.test(table.name)) continue;
      if (_tableContainsEncryptedV2(conn, table.name)) {
        return `database ${rawDbPath} (table "${table.name}")`;
      }
    }
    return null;
  } catch {
    if (_scanFileForPrefixV2(rawDbPath) || _scanFileForPrefixV2(`${rawDbPath}-wal`)) {
      return `database ${rawDbPath}`;
    }
    return null;
  } finally {
    if (conn) {
      try {
        conn.close();
      } catch (err) {
        swallow(err, 'crypto_vault#closeProbeConn');
      }
    }
  }
}

function _configFileContainsEncryptedV2(configPath: string): boolean {
  if (!_isReadableRegularFile(configPath, MAX_SCAN_FILE_BYTES)) {
    return false;
  }
  let rawConfig: string;
  try {
    rawConfig = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    swallow(err, 'crypto_vault#readConfigForV2Scan');
    return false;
  }
  if (!rawConfig.includes(PREFIX_V2) && !rawConfig.includes(PREFIX_V3)) {
    return false;
  }
  try {
    const parsed = JSON.parse(rawConfig) as unknown;
    return _containsEncryptedV2InJsonValue(parsed);
  } catch {
    return _hasValidEncryptedV2Value(rawConfig);
  }
}

function _findExistingEncryptedV2Source(secretFilePath: string, dbPath?: string): string | null {
  const siblingConfig = path.join(path.dirname(secretFilePath), 'config.json');
  if (_configFileContainsEncryptedV2(siblingConfig)) {
    return `config file ${siblingConfig}`;
  }
  return _findEncryptedV2InSqliteDb(dbPath || _resolveRawDbPath());
}

function _formatMissingSecretError(
  secretFilePath: string,
  label: 'key' | 'salt',
  existingSource?: string | null
): string {
  const noun = label === 'salt' ? 'salt' : 'key';
  const sourceClause = existingSource ? ` while encrypted (enc:v2:) secrets already exist in ${existingSource}` : '';
  return (
    `Crypto vault key unavailable or corrupted: missing vault ${noun} file at ${secretFilePath}${sourceClause}. ` +
    `Cannot derive the vault key or decrypt existing enc:v2 secrets without the original ${noun}. ` +
    `Restore ${secretFilePath} from backup (for example via \`konoha db restore <backup>\`) instead of generating a new ${noun}.`
  );
}

function _formatAutoCreatedSecretMismatchError(secretFilePath: string, label: 'key' | 'salt'): string {
  const noun = label === 'salt' ? 'salt' : 'key';
  return (
    `Crypto vault key unavailable or corrupted: vault ${noun} file at ${secretFilePath} was newly auto-created ` +
    `and does not match existing encrypted (enc:v2:) data (or the ciphertext is corrupted). ` +
    `Restore the original ${secretFilePath} from backup (for example via \`konoha db restore <backup>\`).`
  );
}

function markSaltRestored(saltFilePath?: string): void {
  const target = path.resolve(saltFilePath || getSaltFilePath());
  autoCreatedSecretPaths.delete(target);
}

function markKeyRestored(keyFilePath?: string): void {
  const target = path.resolve(keyFilePath || getKeyFilePath());
  autoCreatedSecretPaths.delete(target);
}

function _getOrCreateHexSecretFile(
  filePath: string,
  byteLength: number,
  label: 'key' | 'salt',
  dbPath?: string
): Buffer {
  if (fs.existsSync(filePath)) {
    return _readValidatedHexSecretFile(filePath, byteLength, label);
  }

  const existingSource = _findExistingEncryptedV2Source(filePath, dbPath);
  if (existingSource) {
    throw new Error(_formatMissingSecretError(filePath, label, existingSource));
  }

  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const secret = crypto.randomBytes(byteLength);
    try {
      fs.writeFileSync(filePath, secret.toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
      // Ensure strict 0600 on POSIX regardless of process umask, and user-only ACL on Windows.
      if (process.platform === 'win32') {
        restrictWindowsFileAcl(filePath);
      } else {
        fs.chmodSync(filePath, 0o600);
      }
      autoCreatedSecretPaths.add(path.resolve(filePath));
      return secret;
    } catch (writeErr) {
      if ((writeErr as NodeJS.ErrnoException)?.code === 'EEXIST') {
        return _readValidatedHexSecretFile(filePath, byteLength, label);
      }
      throw writeErr;
    }
  } catch (err) {
    throw new Error(`Crypto vault ${label} unavailable: failed to initialize ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function _deriveMasterKeyWithSalt(masterKey: string, salt: Buffer | string): Buffer {
  return crypto.scryptSync(masterKey, salt, KEY_LENGTH, SCRYPT_OPTIONS);
}

function _getLegacyMasterVaultKey(): Buffer | null {
  const masterKey = process.env.KONOHA_MASTER_KEY || '';
  if (!masterKey) {
    return null;
  }
  if (cachedLegacyMasterKey && cachedLegacyMasterInput === masterKey) {
    return cachedLegacyMasterKey;
  }
  zeroBuffer(cachedLegacyMasterKey);
  cachedLegacyMasterKey = _deriveMasterKeyWithSalt(masterKey, LEGACY_SALT);
  cachedLegacyMasterInput = masterKey;
  return cachedLegacyMasterKey;
}

function getVaultKey(dbPath?: string): Buffer {
  const masterKey = process.env.KONOHA_MASTER_KEY || '';
  const keyFilePath = getKeyFilePath(dbPath);
  const saltFilePath = getSaltFilePath(dbPath);
  const scopeKey = masterKey ? `master:${saltFilePath}:${masterKey}` : `file:${keyFilePath}`;

  if (cachedKey && cachedKeyScope === scopeKey) {
    return cachedKey;
  }

  if (masterKey) {
    const installSalt = _getOrCreateHexSecretFile(saltFilePath, SALT_LENGTH, 'salt', dbPath);
    try {
      const derived = _deriveMasterKeyWithSalt(masterKey, installSalt);
      zeroBuffer(cachedKey);
      cachedKey = derived;
      cachedKeyScope = scopeKey;
      return cachedKey;
    } finally {
      zeroBuffer(installSalt);
    }
  }

  const nextKey = _getOrCreateHexSecretFile(keyFilePath, KEY_LENGTH, 'key', dbPath);
  zeroBuffer(cachedKey);
  cachedKey = nextKey;
  cachedKeyScope = scopeKey;
  return cachedKey;
}

function resetVaultKeyCache(): void {
  zeroBuffers(cachedKey, cachedLegacyMasterKey);
  cachedKey = null;
  cachedKeyScope = null;
  cachedLegacyMasterKey = null;
  cachedLegacyMasterInput = null;
}

function isEncrypted(value: unknown): boolean {
  return typeof value === 'string'
    && (value.startsWith(PREFIX_V1) || value.startsWith(PREFIX_V2) || value.startsWith(PREFIX_V3));
}

function isLegacyV1(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(PREFIX_V1);
}

/** Per-secret key: HKDF over the vault key with the envelope's random salt. */
function _deriveV2Key(vaultKey: Buffer, salt: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', vaultKey, salt, V2_INFO, KEY_LENGTH));
}

function _parseEncryptedEnvelope(str: string): ParsedEnvelope | null {
  const parts = str.split(':');
  const isV1 = parts.length === 5 && parts[0] === 'enc' && parts[1] === 'v1';
  const isV2 = parts.length === 6 && parts[0] === 'enc' && parts[1] === 'v2';
  if (!isV1 && !isV2) {
    return null;
  }
  const offset = isV2 ? 1 : 0;
  return {
    isV2,
    salt: isV2 ? Buffer.from(parts[2], 'hex') : undefined,
    iv: Buffer.from(parts[2 + offset], 'hex'),
    tag: Buffer.from(parts[3 + offset], 'hex'),
    ciphertext: Buffer.from(parts[4 + offset], 'hex')
  };
}

function _decryptEnvelopeWithKey(envelope: ParsedEnvelope, vaultKey: Buffer): string {
  const derivedSubkey = envelope.isV2 ? _deriveV2Key(vaultKey, envelope.salt as Buffer) : null;
  const key = derivedSubkey || vaultKey;
  let decrypted: Buffer | null = null;
  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, key, envelope.iv);
    decipher.setAuthTag(envelope.tag);
    decrypted = Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } finally {
    zeroBuffers(derivedSubkey, decrypted);
  }
}

function _decryptDetailed(str: string): DecryptDetailedResult {
  if (str.startsWith(PREFIX_V3)) {
    throw new Error('Crypto vault key unavailable or corrupted: enc:v3 payload requires decryptSecretWithAad with matching AAD');
  }
  const envelope = _parseEncryptedEnvelope(str);
  if (!envelope) {
    throw new Error('Crypto vault key unavailable or corrupted: malformed encrypted payload');
  }

  const masterKey = process.env.KONOHA_MASTER_KEY || '';
  const activeSecretLabel: 'key' | 'salt' = masterKey ? 'salt' : 'key';
  const activeSecretPath = masterKey ? getSaltFilePath() : getKeyFilePath();
  const missingSecretForV2 = envelope.isV2 && !fs.existsSync(activeSecretPath);

  let primaryError: unknown;
  try {
    if (!missingSecretForV2) {
      try {
        const primaryKey = getVaultKey();
        return { plaintext: _decryptEnvelopeWithKey(envelope, primaryKey), usedLegacySalt: false };
      } catch (err) {
        primaryError = err;
      }
    } else {
      primaryError = new Error(_formatMissingSecretError(activeSecretPath, activeSecretLabel));
    }

    const legacyKey = _getLegacyMasterVaultKey();
    if (legacyKey) {
      try {
        return { plaintext: _decryptEnvelopeWithKey(envelope, legacyKey), usedLegacySalt: true };
      } catch (err) {
        swallow(err, 'crypto_vault#decryptLegacyKeyFallback');
      }
    }
  } finally {
    zeroBuffers(envelope.salt, envelope.iv, envelope.tag, envelope.ciphertext);
  }

  if (envelope.isV2) {
    if (!fs.existsSync(activeSecretPath)) {
      throw new Error(_formatMissingSecretError(activeSecretPath, activeSecretLabel));
    }
    if (autoCreatedSecretPaths.has(path.resolve(activeSecretPath))) {
      throw new Error(_formatAutoCreatedSecretMismatchError(activeSecretPath, activeSecretLabel));
    }
  }

  if (primaryError instanceof Error && /^Crypto vault (?:key|salt) unavailable or corrupted:/i.test(primaryError.message)) {
    throw primaryError;
  }

  throw new Error(
    `Crypto vault key unavailable or corrupted: ${primaryError instanceof Error ? primaryError.message : String(primaryError)}`
  );
}

function _encryptPlaintextWithKey(plaintext: string, vaultKey: Buffer): string {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(IV_LENGTH);
  const plainBuf = Buffer.from(plaintext, 'utf8');
  let key: Buffer | null = null;
  try {
    key = _deriveV2Key(vaultKey, salt);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    const ciphertext = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX_V2}${salt.toString('hex')}:${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
  } finally {
    zeroBuffers(salt, key, iv, plainBuf);
  }
}

function encryptSecretWithKey(plainText: unknown, vaultKey: Buffer): string {
  if (plainText === null || plainText === undefined || plainText === '') {
    return '';
  }
  return _encryptPlaintextWithKey(String(plainText), vaultKey);
}

function decryptSecretWithKey(cipherText: unknown, vaultKey: Buffer): string {
  if (cipherText === null || cipherText === undefined || cipherText === '') {
    return '';
  }
  const str = String(cipherText);
  if (!isEncrypted(str)) {
    return str;
  }
  if (str.startsWith(PREFIX_V3)) {
    throw new Error('Crypto vault key unavailable or corrupted: enc:v3 payload requires decryptSecretWithAad with matching AAD');
  }
  const envelope = _parseEncryptedEnvelope(str);
  if (!envelope) {
    throw new Error('Crypto vault key unavailable or corrupted: malformed encrypted payload');
  }
  try {
    return _decryptEnvelopeWithKey(envelope, vaultKey);
  } catch (err) {
    throw new Error(
      `Crypto vault key unavailable or corrupted: ${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    zeroBuffers(envelope.salt, envelope.iv, envelope.tag, envelope.ciphertext);
  }
}

function encryptSecret(plainText: unknown): string {
  if (plainText === null || plainText === undefined || plainText === '') {
    return '';
  }
  let str = String(plainText);
  if (isEncrypted(str)) {
    const { plaintext, usedLegacySalt } = _decryptDetailed(str);
    if (!isLegacyV1(str) && !usedLegacySalt) {
      return str;
    }
    // Lazy migration: re-seal v1 envelopes and legacy fixed-salt payloads on write.
    str = plaintext;
  }

  return _encryptPlaintextWithKey(str, getVaultKey());
}

function decryptSecret(cipherText: unknown): string {
  if (cipherText === null || cipherText === undefined || cipherText === '') {
    return '';
  }
  const str = String(cipherText);
  if (!isEncrypted(str)) {
    return str;
  }
  return _decryptDetailed(str).plaintext;
}

function encryptSecretWithAad(
  plaintext: string,
  aad: string,
  options?: VaultAadCryptoOptions
): string {
  const vaultKey = options?.key ?? getVaultKey(options?.dbPath);
  return encryptV3Envelope(plaintext, aad, vaultKey);
}

function decryptSecretWithAad(
  ciphertext: string,
  aad: string,
  options?: VaultAadCryptoOptions
): string {
  if (!options?.key) {
    const masterKey = process.env.KONOHA_MASTER_KEY || '';
    const activeLabel: 'key' | 'salt' = masterKey ? 'salt' : 'key';
    const activePath = masterKey ? getSaltFilePath(options?.dbPath) : getKeyFilePath(options?.dbPath);
    if (!fs.existsSync(activePath)) {
      throw new Error(_formatMissingSecretError(activePath, activeLabel));
    }
  }
  const vaultKey = options?.key ?? getVaultKey(options?.dbPath);
  return decryptV3Envelope(ciphertext, aad, vaultKey);
}

function maskSecret(value: unknown, visibleCount = 8): string {
  if (!value) return '';
  const plain = decryptSecret(value);
  if (!plain) return '';
  if (plain.length <= visibleCount) return '***';
  return `${plain.slice(0, visibleCount)}...`;
}

export type { VaultAadCryptoOptions };
export {
  SHARED_SECRET_TABLES,
  getKeyFilePath,
  getSaltFilePath,
  restrictWindowsFileAcl,
  isLegacyV1,
  encryptSecret,
  decryptSecret,
  encryptSecretWithKey,
  decryptSecretWithKey,
  buildVaultCredentialAad,
  encryptSecretWithAad,
  decryptSecretWithAad,
  isEncrypted,
  maskSecret,
  getVaultKey,
  resetVaultKeyCache,
  markSaltRestored,
  markKeyRestored
};
