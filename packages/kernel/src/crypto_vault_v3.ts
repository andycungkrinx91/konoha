/**
 * Konoha Crypto Vault v3 — AAD-bound AES-256-GCM authenticated encryption.
 *
 * Envelope format:
 *   enc:v3:<16B-salt-hex>:<12B-iv-hex>:<16B-tag-hex>:<ciphertext-hex>
 *
 * Per-secret subkey is derived via HKDF-SHA256(vaultKey, salt, 'konoha-vault-v3', 32).
 * Additional Authenticated Data (AAD) binds each ciphertext to its canonical
 * credential identity (name, kind, keyVersion) to prevent row-swapping,
 * renaming, kind-coercion, and downgrade attacks.
 */

'use strict';

import * as crypto from 'node:crypto';
import type { VaultCredentialKind } from '@konoha/contracts';
import { zeroBuffers } from '@konoha/primitives';

export const PREFIX_V3 = 'enc:v3:';
const ALGORITHM = 'aes-256-gcm';
const V3_INFO = 'konoha-vault-v3';
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const HEX_RE = /^[0-9a-fA-F]+$/;

export interface VaultAadCryptoOptions {
  key?: Buffer;
  dbPath?: string;
}

interface ParsedV3Envelope {
  salt: Buffer;
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}

export function normalizeVaultAadName(name: string): string {
  return String(name || '').trim().toLowerCase();
}

export function buildVaultCredentialAad(
  name: string,
  kind: VaultCredentialKind,
  keyVersion: number
): string {
  const normalized = normalizeVaultAadName(name);
  if (!normalized) {
    throw new Error('Crypto vault AAD requires a non-empty credential name');
  }
  if (typeof kind !== 'string' || !kind.trim()) {
    throw new Error('Crypto vault AAD requires a valid credential kind');
  }
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new Error(`Crypto vault AAD requires a positive integer keyVersion, got: ${String(keyVersion)}`);
  }
  return `konoha-vault-v3|cred=${normalized}|kind=${kind}|ver=${keyVersion}`;
}

export function assertValidVaultKeyBuffer(key: Buffer, label = 'vault key'): void {
  if (!Buffer.isBuffer(key) || key.length !== KEY_LENGTH) {
    throw new Error(`Crypto vault ${label} must be a ${KEY_LENGTH}-byte Buffer`);
  }
}

function parseV3Envelope(ciphertext: string): ParsedV3Envelope {
  if (typeof ciphertext !== 'string' || !ciphertext.startsWith(PREFIX_V3)) {
    throw new Error('Crypto vault v3 decryption failed: payload must start with enc:v3:');
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 6 || parts[0] !== 'enc' || parts[1] !== 'v3') {
    throw new Error('Crypto vault v3 decryption failed: malformed enc:v3 envelope');
  }
  const [, , saltHex, ivHex, tagHex, bodyHex] = parts;
  const validHex = (hex: string, expectedLen: number): boolean =>
    hex.length === expectedLen && HEX_RE.test(hex);
  if (
    !validHex(saltHex, SALT_LENGTH * 2)
    || !validHex(ivHex, IV_LENGTH * 2)
    || !validHex(tagHex, TAG_LENGTH * 2)
    || bodyHex.length === 0
    || bodyHex.length % 2 !== 0
    || !HEX_RE.test(bodyHex)
  ) {
    throw new Error('Crypto vault v3 decryption failed: corrupted enc:v3 envelope field');
  }
  return {
    salt: Buffer.from(saltHex, 'hex'),
    iv: Buffer.from(ivHex, 'hex'),
    tag: Buffer.from(tagHex, 'hex'),
    ciphertext: Buffer.from(bodyHex, 'hex')
  };
}

function deriveV3Key(vaultKey: Buffer, salt: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', vaultKey, salt, V3_INFO, KEY_LENGTH));
}

export function encryptV3Envelope(plaintext: string, aad: string, vaultKey: Buffer): string {
  assertValidVaultKeyBuffer(vaultKey);
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new Error('Crypto vault v3 encryption requires non-empty plaintext');
  }
  if (typeof aad !== 'string' || aad.length === 0) {
    throw new Error('Crypto vault v3 encryption requires non-empty AAD');
  }

  let salt: Buffer | null = null;
  let derivedKey: Buffer | null = null;
  let iv: Buffer | null = null;
  let plainBuf: Buffer | null = null;
  let aadBuf: Buffer | null = null;
  try {
    salt = crypto.randomBytes(SALT_LENGTH);
    derivedKey = deriveV3Key(vaultKey, salt);
    iv = crypto.randomBytes(IV_LENGTH);
    plainBuf = Buffer.from(plaintext, 'utf8');
    aadBuf = Buffer.from(aad, 'utf8');

    const cipher = crypto.createCipheriv(ALGORITHM, derivedKey, iv);
    cipher.setAAD(aadBuf);
    const body = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX_V3}${salt.toString('hex')}:${iv.toString('hex')}:${tag.toString('hex')}:${body.toString('hex')}`;
  } finally {
    zeroBuffers(salt, derivedKey, iv, plainBuf, aadBuf);
  }
}

export function decryptV3Envelope(ciphertext: string, aad: string, vaultKey: Buffer): string {
  assertValidVaultKeyBuffer(vaultKey);
  if (typeof aad !== 'string' || aad.length === 0) {
    throw new Error('Crypto vault v3 decryption failed: non-empty AAD is required');
  }

  const envelope = parseV3Envelope(ciphertext);
  let derivedKey: Buffer | null = null;
  let aadBuf: Buffer | null = null;
  let decrypted: Buffer | null = null;
  try {
    derivedKey = deriveV3Key(vaultKey, envelope.salt);
    aadBuf = Buffer.from(aad, 'utf8');
    const decipher = crypto.createDecipheriv(ALGORITHM, derivedKey, envelope.iv);
    decipher.setAAD(aadBuf);
    decipher.setAuthTag(envelope.tag);
    decrypted = Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Crypto vault v3 decryption failed: authentication or AAD mismatch (${msg})`);
  } finally {
    zeroBuffers(derivedKey, aadBuf, decrypted, envelope.salt, envelope.iv, envelope.tag, envelope.ciphertext);
  }
}
