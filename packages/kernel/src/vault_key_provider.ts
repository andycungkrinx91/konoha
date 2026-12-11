/**
 * Konoha 3-Tier Vault Master Key Provider.
 *
 * Tiers (highest to lowest in-process isolation):
 *   1. `passphrase`  — scrypt-derived KEK held strictly in RAM with auto-lock TTL;
 *                      only a non-secret HMAC verifier JSON (0600) is persisted.
 *   2. `os_keychain` — native OS secret store (macOS Keychain, Linux Secret Service,
 *                      Windows DPAPI) invoked via execFileSync with shell:false & stdin.
 *   3. `sidecar`     — headless fallback delegating to `.vault_key` / `.vault_salt` (0600).
 */

'use strict';

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { VaultKeyProviderMode } from '@konoha/contracts';
import { zeroBuffer, zeroBuffers } from '@konoha/primitives';
import { getKeyFilePath, getVaultKey } from './crypto_vault.js';
import { findExecutableOnPath } from './platform_utils.js';

const KEY_LENGTH = 32;
const SALT_LENGTH = 32;
const DEFAULT_LOCK_TTL_MS = 30 * 60 * 1000;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };
const VERIFY_DOMAIN = 'konoha-vault-passphrase-verify-v1';
const PASSPHRASE_FILE_NAME = '.vault_passphrase.json';
const MODE_FILE_NAME = '.vault_key_mode.json';
const DPAPI_FILE_NAME = '.vault_key.dpapi';
const KEYCHAIN_SERVICE = 'konoha-vault';
const VALID_MODES = new Set<VaultKeyProviderMode>(['passphrase', 'os_keychain', 'sidecar']);
const HEX_64_RE = /^[0-9a-fA-F]{64}$/;

export interface VaultKeychainAdapter {
  isAvailable(): boolean;
  readMasterKey(): Buffer | null;
  writeMasterKey(key: Buffer): void;
  deleteMasterKey?(): void;
}

export interface VaultKeyProviderOptions {
  dbPath?: string;
  ttlMs?: number;
  mode?: VaultKeyProviderMode | 'auto';
  keychainAdapter?: VaultKeychainAdapter;
  nowMs?: () => number;
}

export interface VaultKeyProviderStatus {
  mode: VaultKeyProviderMode;
  locked: boolean;
  initialized: boolean;
  lockExpiresAt: string | null;
  ttlMs: number | null;
  keychainAvailable: boolean;
}

interface PassphraseVerifierRecord {
  version: 1;
  mode: 'passphrase';
  saltHex: string;
  verifyHashHex: string;
  ttlMs: number;
}

interface CachedRamKek {
  key: Buffer;
  expiresAt: number;
  ttlMs: number;
  timer: NodeJS.Timeout | null;
}

const ramKekCache = new Map<string, CachedRamKek>();

function resolveScopeDir(dbPath?: string): string {
  return path.resolve(path.dirname(getKeyFilePath(dbPath)));
}

export function getPassphraseVerifierPath(dbPath?: string): string {
  return path.join(resolveScopeDir(dbPath), PASSPHRASE_FILE_NAME);
}

function getModeFilePath(scopeDir: string): string {
  return path.join(scopeDir, MODE_FILE_NAME);
}

function resolveTtlMs(explicitTtlMs?: number, fallbackTtlMs?: number): number {
  if (typeof explicitTtlMs === 'number' && Number.isFinite(explicitTtlMs) && explicitTtlMs > 0) {
    return Math.floor(explicitTtlMs);
  }
  const envRaw = process.env.KONOHA_VAULT_LOCK_TTL_MS;
  if (envRaw) {
    const parsed = Number(envRaw);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.floor(parsed);
    }
  }
  if (typeof fallbackTtlMs === 'number' && Number.isFinite(fallbackTtlMs) && fallbackTtlMs > 0) {
    return Math.floor(fallbackTtlMs);
  }
  return DEFAULT_LOCK_TTL_MS;
}

function writeSecretFileAtomic0600(destPath: string, content: string): void {
  const dir = path.dirname(destPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const existing = fs.lstatSync(destPath, { throwIfNoEntry: false });
  if (existing && existing.isSymbolicLink()) {
    throw new Error(`Refusing symbolic link vault state file: ${destPath}`);
  }
  const tmpPath = path.join(
    dir,
    `.${path.basename(destPath)}.tmp_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
  );
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    if (process.platform !== 'win32') {
      fs.chmodSync(tmpPath, 0o600);
    }
    fs.renameSync(tmpPath, destPath);
    if (process.platform !== 'win32') {
      fs.chmodSync(destPath, 0o600);
    }
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      fs.rmSync(tmpPath, { force: true });
    }
    throw err;
  }
}

function readPassphraseVerifier(scopeDir: string): PassphraseVerifierRecord | null {
  const filePath = path.join(scopeDir, PASSPHRASE_FILE_NAME);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`Vault passphrase verifier is invalid at ${filePath}`);
  }
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PassphraseVerifierRecord>;
  const valid = parsed
    && parsed.version === 1
    && parsed.mode === 'passphrase'
    && typeof parsed.saltHex === 'string' && HEX_64_RE.test(parsed.saltHex)
    && typeof parsed.verifyHashHex === 'string' && HEX_64_RE.test(parsed.verifyHashHex);
  if (!valid) {
    throw new Error(`Vault passphrase verifier is corrupted at ${filePath}`);
  }
  return {
    version: 1,
    mode: 'passphrase',
    saltHex: parsed.saltHex as string,
    verifyHashHex: parsed.verifyHashHex as string,
    ttlMs: resolveTtlMs(undefined, parsed.ttlMs)
  };
}

function readPersistedMode(scopeDir: string): VaultKeyProviderMode | null {
  const modePath = getModeFilePath(scopeDir);
  if (!fs.existsSync(modePath)) {
    return null;
  }
  const parsed = JSON.parse(fs.readFileSync(modePath, 'utf8')) as { mode?: unknown };
  if (typeof parsed.mode === 'string' && VALID_MODES.has(parsed.mode as VaultKeyProviderMode)) {
    return parsed.mode as VaultKeyProviderMode;
  }
  return null;
}

function lockScope(scopeDir: string): void {
  const entry = ramKekCache.get(scopeDir);
  if (!entry) return;
  if (entry.timer) {
    clearTimeout(entry.timer);
  }
  zeroBuffer(entry.key);
  ramKekCache.delete(scopeDir);
}

function cacheRamKek(scopeDir: string, kek: Buffer, ttlMs: number, nowFn: () => number): void {
  lockScope(scopeDir);
  const expiresAt = nowFn() + ttlMs;
  const timer = setTimeout(() => {
    lockScope(scopeDir);
  }, ttlMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  ramKekCache.set(scopeDir, { key: kek, expiresAt, ttlMs, timer });
}

function keychainAccountForScope(scopeDir: string): string {
  const hash = crypto.createHash('sha256').update(scopeDir).digest('hex').slice(0, 16);
  return `master-key-${hash}`;
}

function parseHexKeyOrNull(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (!HEX_64_RE.test(trimmed)) return null;
  return Buffer.from(trimmed, 'hex');
}

function createDarwinKeychainAdapter(account: string): VaultKeychainAdapter {
  return {
    isAvailable: () => fs.existsSync('/usr/bin/security'),
    readMasterKey: () => {
      try {
        const out = execFileSync(
          'security',
          ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
        );
        return parseHexKeyOrNull(out);
      } catch {
        return null;
      }
    },
    writeMasterKey: (key: Buffer) => {
      const hex = key.toString('hex');
      const cmd = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${account} -w ${hex}\n`;
      execFileSync('security', ['-i'], { input: cmd, encoding: 'utf8', stdio: ['pipe', 'ignore', 'pipe'] });
    },
    deleteMasterKey: () => {
      try {
        execFileSync('security', ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account], {
          stdio: 'ignore'
        });
      } catch {
        // Key entry may already be absent.
      }
    }
  };
}

function createLinuxKeychainAdapter(account: string): VaultKeychainAdapter {
  const resolveSecretTool = (): string | null => {
    if (!process.env.DBUS_SESSION_BUS_ADDRESS) return null;
    return findExecutableOnPath('secret-tool');
  };
  return {
    isAvailable: () => resolveSecretTool() !== null,
    readMasterKey: () => {
      const bin = resolveSecretTool();
      if (!bin) return null;
      try {
        const out = execFileSync(
          bin,
          ['lookup', 'service', KEYCHAIN_SERVICE, 'account', account],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
        );
        return parseHexKeyOrNull(out);
      } catch {
        return null;
      }
    },
    writeMasterKey: (key: Buffer) => {
      const bin = resolveSecretTool();
      if (!bin) {
        throw new Error('VAULT_KEYCHAIN_UNAVAILABLE: Linux secret-tool is unavailable');
      }
      execFileSync(
        bin,
        ['store', '--label=Konoha Vault Master Key', 'service', KEYCHAIN_SERVICE, 'account', account],
        { input: key.toString('hex'), encoding: 'utf8', stdio: ['pipe', 'ignore', 'pipe'] }
      );
    },
    deleteMasterKey: () => {
      const bin = resolveSecretTool();
      if (!bin) return;
      try {
        execFileSync(bin, ['clear', 'service', KEYCHAIN_SERVICE, 'account', account], {
          stdio: 'ignore'
        });
      } catch {
        // Key entry may already be absent.
      }
    }
  };
}

function createWindowsDpapiAdapter(scopeDir: string): VaultKeychainAdapter {
  const dpapiPath = path.join(scopeDir, DPAPI_FILE_NAME);
  return {
    isAvailable: () => process.platform === 'win32',
    readMasterKey: () => {
      if (!fs.existsSync(dpapiPath)) return null;
      const b64 = fs.readFileSync(dpapiPath, 'utf8').trim();
      const psScript = [
        'Add-Type -AssemblyName System.Security;',
        '$raw = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());',
        '$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
        '[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($plain))'
      ].join(' ');
      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { input: b64, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
      );
      return parseHexKeyOrNull(out);
    },
    writeMasterKey: (key: Buffer) => {
      const psScript = [
        'Add-Type -AssemblyName System.Security;',
        '$bytes = [System.Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd().Trim());',
        '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
        '[Console]::Out.Write([Convert]::ToBase64String($enc))'
      ].join(' ');
      const protectedB64 = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { input: key.toString('hex'), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
      ).trim();
      writeSecretFileAtomic0600(dpapiPath, `${protectedB64}\n`);
    },
    deleteMasterKey: () => {
      if (fs.existsSync(dpapiPath)) {
        fs.rmSync(dpapiPath, { force: true });
      }
    }
  };
}

export function createDefaultOsKeychainAdapter(scopeDir: string): VaultKeychainAdapter {
  const account = keychainAccountForScope(scopeDir);
  if (process.platform === 'darwin') return createDarwinKeychainAdapter(account);
  if (process.platform === 'win32') return createWindowsDpapiAdapter(scopeDir);
  return createLinuxKeychainAdapter(account);
}

function resolveEffectiveMode(
  scopeDir: string,
  options?: VaultKeyProviderOptions
): { mode: VaultKeyProviderMode; adapter: VaultKeychainAdapter; isAuto: boolean } {
  const adapter = options?.keychainAdapter || createDefaultOsKeychainAdapter(scopeDir);
  const requested = options?.mode;
  if (requested && requested !== 'auto') {
    if (!VALID_MODES.has(requested)) {
      throw new Error(`Invalid vault key provider mode: ${String(requested)}`);
    }
    return { mode: requested, adapter, isAuto: false };
  }
  const persisted = readPersistedMode(scopeDir);
  if (persisted) {
    return { mode: persisted, adapter, isAuto: false };
  }
  if (fs.existsSync(path.join(scopeDir, PASSPHRASE_FILE_NAME))) {
    return { mode: 'passphrase', adapter, isAuto: false };
  }
  if (requested === 'auto' && adapter.isAvailable()) {
    return { mode: 'os_keychain', adapter, isAuto: true };
  }
  return { mode: 'sidecar', adapter, isAuto: requested === 'auto' };
}

export function setVaultKeyMode(
  mode: VaultKeyProviderMode,
  options?: VaultKeyProviderOptions
): VaultKeyProviderStatus {
  if (!VALID_MODES.has(mode)) {
    throw new Error(`Unsupported vault key provider mode: ${String(mode)}`);
  }
  const scopeDir = resolveScopeDir(options?.dbPath);
  if (mode === 'os_keychain') {
    const adapter = options?.keychainAdapter || createDefaultOsKeychainAdapter(scopeDir);
    if (!adapter.isAvailable()) {
      throw new Error('VAULT_KEYCHAIN_UNAVAILABLE: OS keychain is unavailable on this host');
    }
  }
  if (mode !== 'passphrase') {
    lockScope(scopeDir);
  }
  writeSecretFileAtomic0600(
    getModeFilePath(scopeDir),
    `${JSON.stringify({ version: 1, mode }, null, 2)}\n`
  );
  return getVaultKeyStatus({ ...options, mode });
}

export function initializePassphraseMode(
  passphrase: string,
  options?: VaultKeyProviderOptions
): VaultKeyProviderStatus {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new Error('Vault passphrase must be a non-empty string');
  }
  const scopeDir = resolveScopeDir(options?.dbPath);
  const ttlMs = resolveTtlMs(options?.ttlMs);
  const nowFn = options?.nowMs || Date.now;
  const salt = crypto.randomBytes(SALT_LENGTH);
  let kek: Buffer | null = null;
  try {
    kek = crypto.scryptSync(passphrase, salt, KEY_LENGTH, SCRYPT_OPTIONS);
    const verifyHashHex = crypto.createHmac('sha256', kek).update(VERIFY_DOMAIN).digest('hex');
    const record: PassphraseVerifierRecord = {
      version: 1,
      mode: 'passphrase',
      saltHex: salt.toString('hex'),
      verifyHashHex,
      ttlMs
    };
    writeSecretFileAtomic0600(
      path.join(scopeDir, PASSPHRASE_FILE_NAME),
      `${JSON.stringify(record, null, 2)}\n`
    );
    writeSecretFileAtomic0600(
      getModeFilePath(scopeDir),
      `${JSON.stringify({ version: 1, mode: 'passphrase' }, null, 2)}\n`
    );
    cacheRamKek(scopeDir, kek, ttlMs, nowFn);
    kek = null;
  } finally {
    zeroBuffers(salt, kek);
  }
  return getVaultKeyStatus(options);
}

export function unlockVaultWithPassphrase(
  passphrase: string,
  options?: VaultKeyProviderOptions
): VaultKeyProviderStatus {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new Error('VAULT_INVALID_PASSPHRASE: passphrase must be a non-empty string');
  }
  const scopeDir = resolveScopeDir(options?.dbPath);
  const verifier = readPassphraseVerifier(scopeDir);
  if (!verifier) {
    throw new Error('VAULT_NOT_INITIALIZED: passphrase mode is not initialized for this vault');
  }

  const nowFn = options?.nowMs || Date.now;
  const ttlMs = resolveTtlMs(options?.ttlMs, verifier.ttlMs);
  const salt = Buffer.from(verifier.saltHex, 'hex');
  const expectedVerify = Buffer.from(verifier.verifyHashHex, 'hex');
  let candidateKek: Buffer | null = null;
  let candidateVerify: Buffer | null = null;
  try {
    candidateKek = crypto.scryptSync(passphrase, salt, KEY_LENGTH, SCRYPT_OPTIONS);
    candidateVerify = crypto.createHmac('sha256', candidateKek).update(VERIFY_DOMAIN).digest();
    const matched = candidateVerify.length === expectedVerify.length
      && crypto.timingSafeEqual(candidateVerify, expectedVerify);
    if (!matched) {
      throw new Error('VAULT_INVALID_PASSPHRASE: passphrase verification failed');
    }
    cacheRamKek(scopeDir, candidateKek, ttlMs, nowFn);
    candidateKek = null;
  } finally {
    zeroBuffers(salt, expectedVerify, candidateVerify, candidateKek);
  }
  return getVaultKeyStatus(options);
}

export function lockVault(options?: { dbPath?: string }): void {
  if (options?.dbPath) {
    lockScope(resolveScopeDir(options.dbPath));
    return;
  }
  for (const scopeDir of Array.from(ramKekCache.keys())) {
    lockScope(scopeDir);
  }
}

export function isVaultLocked(options?: VaultKeyProviderOptions): boolean {
  const scopeDir = resolveScopeDir(options?.dbPath);
  const { mode } = resolveEffectiveMode(scopeDir, options);
  if (mode !== 'passphrase') {
    return false;
  }
  const nowFn = options?.nowMs || Date.now;
  const entry = ramKekCache.get(scopeDir);
  if (!entry) return true;
  if (nowFn() >= entry.expiresAt) {
    lockScope(scopeDir);
    return true;
  }
  return false;
}

export function getVaultKeyStatus(options?: VaultKeyProviderOptions): VaultKeyProviderStatus {
  const scopeDir = resolveScopeDir(options?.dbPath);
  const { mode, adapter } = resolveEffectiveMode(scopeDir, options);
  const nowFn = options?.nowMs || Date.now;
  const keychainAvailable = adapter.isAvailable();

  if (mode === 'passphrase') {
    const verifier = readPassphraseVerifier(scopeDir);
    const entry = ramKekCache.get(scopeDir);
    if (entry && nowFn() >= entry.expiresAt) {
      lockScope(scopeDir);
    }
    const active = ramKekCache.get(scopeDir);
    return {
      mode,
      locked: !active,
      initialized: Boolean(verifier),
      lockExpiresAt: active ? new Date(active.expiresAt).toISOString() : null,
      ttlMs: active ? active.ttlMs : (verifier ? verifier.ttlMs : resolveTtlMs(options?.ttlMs)),
      keychainAvailable
    };
  }

  return {
    mode,
    locked: false,
    initialized: true,
    lockExpiresAt: null,
    ttlMs: null,
    keychainAvailable
  };
}

export function resolveVaultMasterKey(options?: VaultKeyProviderOptions): Buffer {
  const scopeDir = resolveScopeDir(options?.dbPath);
  const { mode, adapter, isAuto } = resolveEffectiveMode(scopeDir, options);
  const nowFn = options?.nowMs || Date.now;

  if (mode === 'passphrase') {
    const entry = ramKekCache.get(scopeDir);
    if (!entry || nowFn() >= entry.expiresAt) {
      lockScope(scopeDir);
      throw new Error(
        'VAULT_LOCKED: Konoha vault is locked. Unlock with your passphrase via `konoha vault unlock`.'
      );
    }
    return Buffer.from(entry.key);
  }

  if (mode === 'os_keychain') {
    if (!adapter.isAvailable()) {
      if (isAuto) {
        return Buffer.from(getVaultKey(options?.dbPath));
      }
      throw new Error('VAULT_KEYCHAIN_UNAVAILABLE: OS keychain is configured but unavailable on this host');
    }
    const existing = adapter.readMasterKey();
    if (existing && existing.length === KEY_LENGTH) {
      return existing;
    }
    const generated = crypto.randomBytes(KEY_LENGTH);
    adapter.writeMasterKey(generated);
    return generated;
  }

  return Buffer.from(getVaultKey(options?.dbPath));
}

export function resetVaultKeyProviderState(): void {
  for (const scopeDir of Array.from(ramKekCache.keys())) {
    lockScope(scopeDir);
  }
}
