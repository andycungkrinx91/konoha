/**
 * Konoha Crypto Vault - AES-256-GCM Secret Encryption Layer
 * Provides authenticated symmetric encryption for sensitive credentials at rest (e.g. Telegram bot tokens, webhook secrets).
 */

'use strict';

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';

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
const MEMORY_VAULT_KEY_DIR = path.join(os.tmpdir(), `konoha-vault-mem-${process.pid}`);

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

function getKeyFilePath(): string {
  const rawDbPath = _resolveRawDbPath();
  if (_isMemoryDbPath(rawDbPath)) {
    return path.join(MEMORY_VAULT_KEY_DIR, '.vault_key');
  }
  return path.join(path.dirname(rawDbPath), '.vault_key');
}

/** Return the per-install KDF salt path persisted next to `.vault_key`. */
function getSaltFilePath(): string {
  return path.join(path.dirname(getKeyFilePath()), '.vault_salt');
}

function _readValidatedHexSecretFile(filePath: string, byteLength: number, label: 'key' | 'salt'): Buffer {
  const expectedHexLength = byteLength * 2;
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf8').trim();
  } catch (err) {
    throw new Error(`Crypto vault ${label} unavailable: failed to read ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (raw.length !== expectedHexLength || !/^[0-9a-fA-F]+$/.test(raw)) {
    throw new Error(`Crypto vault ${label} unavailable or corrupted: invalid ${label} format in ${filePath}`);
  }
  return Buffer.from(raw, 'hex');
}

function _getOrCreateHexSecretFile(filePath: string, byteLength: number, label: 'key' | 'salt'): Buffer {
  if (fs.existsSync(filePath)) {
    return _readValidatedHexSecretFile(filePath, byteLength, label);
  }

  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const secret = crypto.randomBytes(byteLength);
    try {
      fs.writeFileSync(filePath, secret.toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
      // Ensure strict 0600 on POSIX regardless of process umask.
      if (process.platform !== 'win32') {
        fs.chmodSync(filePath, 0o600);
      }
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
  cachedLegacyMasterKey = _deriveMasterKeyWithSalt(masterKey, LEGACY_SALT);
  cachedLegacyMasterInput = masterKey;
  return cachedLegacyMasterKey;
}

function getVaultKey(): Buffer {
  const masterKey = process.env.KONOHA_MASTER_KEY || '';
  const keyFilePath = getKeyFilePath();
  const saltFilePath = getSaltFilePath();
  const scopeKey = masterKey ? `master:${saltFilePath}:${masterKey}` : `file:${keyFilePath}`;

  if (cachedKey && cachedKeyScope === scopeKey) {
    return cachedKey;
  }

  if (masterKey) {
    const installSalt = _getOrCreateHexSecretFile(saltFilePath, SALT_LENGTH, 'salt');
    cachedKey = _deriveMasterKeyWithSalt(masterKey, installSalt);
    cachedKeyScope = scopeKey;
    return cachedKey;
  }

  cachedKey = _getOrCreateHexSecretFile(keyFilePath, KEY_LENGTH, 'key');
  cachedKeyScope = scopeKey;
  return cachedKey;
}

function resetVaultKeyCache(): void {
  cachedKey = null;
  cachedKeyScope = null;
  cachedLegacyMasterKey = null;
  cachedLegacyMasterInput = null;
}

function isEncrypted(value: unknown): boolean {
  return typeof value === 'string' && (value.startsWith(PREFIX_V1) || value.startsWith(PREFIX_V2));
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
  const key = envelope.isV2 ? _deriveV2Key(vaultKey, envelope.salt as Buffer) : vaultKey;
  const decipher = crypto.createDecipheriv(ALGORITHM, key, envelope.iv);
  decipher.setAuthTag(envelope.tag);
  const decrypted = Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

function _decryptDetailed(str: string): DecryptDetailedResult {
  const envelope = _parseEncryptedEnvelope(str);
  if (!envelope) {
    throw new Error('Crypto vault key unavailable or corrupted: malformed encrypted payload');
  }

  let primaryError: unknown;
  try {
    const primaryKey = getVaultKey();
    return { plaintext: _decryptEnvelopeWithKey(envelope, primaryKey), usedLegacySalt: false };
  } catch (err) {
    primaryError = err;
  }

  const legacyKey = _getLegacyMasterVaultKey();
  if (legacyKey) {
    try {
      return { plaintext: _decryptEnvelopeWithKey(envelope, legacyKey), usedLegacySalt: true };
    } catch (_) {
      // Fall through and surface primary decryption error.
    }
  }

  throw new Error(
    `Crypto vault key unavailable or corrupted: ${primaryError instanceof Error ? primaryError.message : String(primaryError)}`
  );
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

  const vaultKey = getVaultKey();
  const salt = crypto.randomBytes(16);
  const key = _deriveV2Key(vaultKey, salt);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${PREFIX_V2}${salt.toString('hex')}:${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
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

function maskSecret(value: unknown, visibleCount = 8): string {
  if (!value) return '';
  const plain = decryptSecret(value);
  if (!plain) return '';
  if (plain.length <= visibleCount) return '***';
  return `${plain.slice(0, visibleCount)}...`;
}

export {
  getKeyFilePath,
  getSaltFilePath,
  isLegacyV1,
  encryptSecret,
  decryptSecret,
  isEncrypted,
  maskSecret,
  getVaultKey,
  resetVaultKeyCache
};
