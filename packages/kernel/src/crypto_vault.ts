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
const SALT = 'konoha-vault-salt-v1';
const PREFIX_V1 = 'enc:v1:';
const PREFIX_V2 = 'enc:v2:';
const PREFIX = PREFIX_V2;
const V2_INFO = 'konoha-vault-v2';

let cachedKey: Buffer | null = null;
let cachedKeyScope: string | null = null;
const MEMORY_VAULT_KEY_DIR = path.join(os.tmpdir(), `konoha-vault-mem-${process.pid}`);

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

function _readValidatedKeyFile(keyFilePath: string): Buffer {
  let raw: string;
  try {
    raw = fs.readFileSync(keyFilePath, 'utf8').trim();
  } catch (err) {
    throw new Error(`Crypto vault key unavailable: failed to read ${keyFilePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error(`Crypto vault key unavailable or corrupted: invalid key format in ${keyFilePath}`);
  }
  return Buffer.from(raw, 'hex');
}

function getVaultKey(): Buffer {
  const masterKey = process.env.KONOHA_MASTER_KEY || '';
  const keyFilePath = getKeyFilePath();
  const scopeKey = masterKey ? `master:${masterKey}` : `file:${keyFilePath}`;

  if (cachedKey && cachedKeyScope === scopeKey) {
    return cachedKey;
  }

  if (masterKey) {
    cachedKey = crypto.scryptSync(masterKey, SALT, KEY_LENGTH, { N: 16384, r: 8, p: 1 });
    cachedKeyScope = scopeKey;
    return cachedKey;
  }

  if (fs.existsSync(keyFilePath)) {
    cachedKey = _readValidatedKeyFile(keyFilePath);
    cachedKeyScope = scopeKey;
    return cachedKey;
  }

  try {
    const dir = path.dirname(keyFilePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const newKey = crypto.randomBytes(KEY_LENGTH);
    try {
      fs.writeFileSync(keyFilePath, newKey.toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
      cachedKey = newKey;
      cachedKeyScope = scopeKey;
      return cachedKey;
    } catch (writeErr) {
      if ((writeErr as NodeJS.ErrnoException)?.code === 'EEXIST') {
        cachedKey = _readValidatedKeyFile(keyFilePath);
        cachedKeyScope = scopeKey;
        return cachedKey;
      }
      throw writeErr;
    }
  } catch (err) {
    throw new Error(`Crypto vault key unavailable: failed to initialize ${keyFilePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function resetVaultKeyCache(): void {
  cachedKey = null;
  cachedKeyScope = null;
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

function encryptSecret(plainText: unknown): string {
  if (plainText === null || plainText === undefined || plainText === '') {
    return '';
  }
  let str = String(plainText);
  if (isEncrypted(str)) {
    if (!isLegacyV1(str)) return str;
    // Lazy migration: a v1 secret is re-sealed as v2 the next time it is written.
    str = decryptSecret(str);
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

  const parts = str.split(':');
  const isV1 = parts.length === 5 && parts[0] === 'enc' && parts[1] === 'v1';
  const isV2 = parts.length === 6 && parts[0] === 'enc' && parts[1] === 'v2';
  if (!isV1 && !isV2) {
    throw new Error('Crypto vault key unavailable or corrupted: malformed encrypted payload');
  }

  try {
    const vaultKey = getVaultKey();
    const offset = isV2 ? 1 : 0;
    const key = isV2 ? _deriveV2Key(vaultKey, Buffer.from(parts[2], 'hex')) : vaultKey;
    const iv = Buffer.from(parts[2 + offset], 'hex');
    const tag = Buffer.from(parts[3 + offset], 'hex');
    const ciphertext = Buffer.from(parts[4 + offset], 'hex');
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    throw new Error(`Crypto vault key unavailable or corrupted: ${err instanceof Error ? err.message : String(err)}`);
  }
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
  isLegacyV1,
  encryptSecret,
  decryptSecret,
  isEncrypted,
  maskSecret,
  getVaultKey,
  resetVaultKeyCache
};
