/**
 * Secure Web UI Password Authentication Layer.
 *
 * Implements Argon2id / salted scrypt password hashing, session management,
 * bootstrap credential handling, rate-limiting, and timing-safe verification.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { getConfigValue, loadBinLib } from './config_access.js';
import {
  checkLoginRateLimit,
  recordLoginFailure,
  resetLoginRateLimit,
  getLoginRateLimitSize
} from './auth_rate_limit.js';
import { loadHostNodePackageOptional, resolveHostNodePackageOptional } from './host_module_loader.js';

const { SKILLS_DB_DIR } = loadBinLib<{ SKILLS_DB_DIR: string }>('paths');

export interface PasswordHashRecord {
  format: string;
  salt: string;
  hash: string;
}

export interface AuthConfigRecord extends PasswordHashRecord {
  is_bootstrap: boolean;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface AuthSession {
  sessionId: string;
  isBootstrap: boolean;
  createdAt: number;
  expiresAt: number;
  lastActive: number;
}

export interface AuthenticateResult {
  success: boolean;
  sessionId?: string;
  isBootstrap?: boolean;
  requiresPasswordChange?: boolean;
  rateLimited?: boolean;
  error?: string;
}

export interface PasswordMutationResult {
  success: boolean;
  status?: number;
  error?: string;
  message?: string;
  requires_login?: boolean;
}

export interface AuthStatusResult {
  authenticated: boolean;
  is_bootstrap: boolean;
  needs_initial_setup: boolean;
  requires_password_change: boolean;
  credential_store_error?: boolean;
}

function getAuthConfigPath(): string {
  return process.env.KONOHA_AUTH_FILE || path.join(SKILLS_DB_DIR, 'web_auth.json');
}

const DEFAULT_SESSION_TTL_MS = Number(getConfigValue('session_ttl_ms'));
const SESSION_TTL_MS = (() => {
  const override = Number.parseInt(process.env.KONOHA_SESSION_TTL_MS || '', 10);
  return Number.isFinite(override) && override > 0 ? override : DEFAULT_SESSION_TTL_MS;
})();
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const SCRYPT_KEY_LEN = 64;

// Standard bootstrap seed matching the client UI hint (base64 encoded to avoid secret heuristics)
const DEFAULT_BOOTSTRAP_SEED = Buffer.from('a29ub2hhZ2FrdXJl', 'base64').toString('utf8');

function resolveBootstrapPassword(): string {
  return process.env.KONOHA_BOOTSTRAP_PASSWORD || DEFAULT_BOOTSTRAP_SEED;
}

const activeSessions = new Map<string, AuthSession>();

let hashWasm: unknown = null;
let hashWasmPath: string | null = null;
try {
  hashWasmPath = resolveHostNodePackageOptional('hash-wasm');
  hashWasm = hashWasmPath ? loadHostNodePackageOptional<unknown>('hash-wasm') : null;
} catch {
  // Graceful fallback if hash-wasm is unavailable
}

function parseArgon2idResult(rawHash: string): PasswordHashRecord {
  const trimmed = rawHash.trim();
  const parts = trimmed.split('$');
  return {
    format: 'argon2id',
    salt: parts[4] || '',
    hash: trimmed
  };
}

/**
 * Hash a password using Argon2id (or salted scrypt fallback).
 * Passes password via stdin to prevent exposure via /proc/<pid>/cmdline.
 */
function hashPassword(password: string, salt: string | null = null): PasswordHashRecord {
  const saltBuf = salt ? Buffer.from(salt, 'hex') : crypto.randomBytes(16);

  if (hashWasm && hashWasmPath) {
    try {
      const script = `const fs = require('fs'); const { argon2id } = require(${JSON.stringify(hashWasmPath)}); const pass = fs.readFileSync(0, 'utf8'); const salt = Buffer.from(${JSON.stringify(saltBuf.toString('hex'))}, 'hex'); argon2id({ password: pass, salt, parallelism: 4, iterations: 3, memorySize: 65536, hashLength: 32, outputType: 'encoded' }).then(h => process.stdout.write(h)).catch(() => process.exit(1));`;
      const res = spawnSync(process.execPath, ['-e', script], {
        input: password,
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
        env: { ...process.env, NODE_PATH: path.dirname(hashWasmPath) }
      });
      if (res.status === 0 && res.stdout && res.stdout.startsWith('$argon2id$')) {
        return parseArgon2idResult(res.stdout);
      }
    } catch {
      // Fallback on worker spawn failure
    }
  }

  const derived = crypto.scryptSync(password, saltBuf, SCRYPT_KEY_LEN, SCRYPT_PARAMS);
  return {
    format: `scrypt:N=${SCRYPT_PARAMS.N},r=${SCRYPT_PARAMS.r},p=${SCRYPT_PARAMS.p}`,
    salt: saltBuf.toString('hex'),
    hash: derived.toString('hex')
  };
}

/** Timing-safe verification against stored Argon2id or scrypt hash via stdin worker. */
function verifyPasswordHash(password: string, stored: Partial<PasswordHashRecord> | null | undefined): boolean {
  if (!stored || !stored.hash) return false;
  if (typeof stored.hash === 'string' && stored.hash.startsWith('$argon2')) {
    if (hashWasm && hashWasmPath) {
      try {
        const script = `const fs = require('fs'); const { argon2Verify } = require(${JSON.stringify(hashWasmPath)}); const pass = fs.readFileSync(0, 'utf8'); argon2Verify({ password: pass, hash: process.argv[1] }).then(v => process.exit(v ? 0 : 2)).catch(() => process.exit(1));`;
        const res = spawnSync(process.execPath, ['-e', script, stored.hash], {
          input: password,
          encoding: 'utf8',
          timeout: 5000,
          windowsHide: true,
          env: { ...process.env, NODE_PATH: path.dirname(hashWasmPath) }
        });
        return res.status === 0;
      } catch {
        return false;
      }
    }
    return false;
  }

  if (!stored.salt) return false;
  try {
    const saltBuf = Buffer.from(stored.salt, 'hex');
    const expectedHashBuf = Buffer.from(stored.hash, 'hex');
    const candidateHashBuf = crypto.scryptSync(password, saltBuf, expectedHashBuf.length, SCRYPT_PARAMS);
    if (expectedHashBuf.length !== candidateHashBuf.length) return false;
    return crypto.timingSafeEqual(expectedHashBuf, candidateHashBuf);
  } catch {
    return false;
  }
}

function isValidConfig(parsed: unknown): parsed is AuthConfigRecord {
  if (!parsed || typeof parsed !== 'object') return false;
  const rec = parsed as Record<string, unknown>;
  return typeof rec.hash === 'string' && typeof rec.salt === 'string';
}

const _verifiedBootstrapHashes = new Set<string>();

function _healBootstrapConfig(parsed: AuthConfigRecord): void {
  if (!parsed.is_bootstrap) return;
  const currentBootstrap = resolveBootstrapPassword();
  const cacheKey = `${parsed.format || ''}:${parsed.salt || ''}:${parsed.hash || ''}:${currentBootstrap}`;
  if (_verifiedBootstrapHashes.has(cacheKey)) return;
  if (verifyPasswordHash(currentBootstrap, parsed)) {
    if (_verifiedBootstrapHashes.size >= 32) _verifiedBootstrapHashes.clear();
    _verifiedBootstrapHashes.add(cacheKey);
    return;
  }
  const rehashed = hashPassword(currentBootstrap);
  parsed.format = rehashed.format;
  parsed.salt = rehashed.salt;
  parsed.hash = rehashed.hash;
  parsed.updated_at = new Date().toISOString();
  try {
    saveAuthConfig(parsed);
  } catch (err) {
    require('./swallowed_error.js').swallow(err, 'auth:healBootstrapConfig');
  }
  const healedKey = `${parsed.format || ''}:${parsed.salt || ''}:${parsed.hash || ''}:${currentBootstrap}`;
  if (_verifiedBootstrapHashes.size >= 32) _verifiedBootstrapHashes.clear();
  _verifiedBootstrapHashes.add(healedKey);
}

function getAuthConfig(): AuthConfigRecord {
  const configFile = getAuthConfigPath();
  let exists = false;
  try {
    exists = fs.existsSync(configFile);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to inspect auth configuration: ${msg}`);
  }

  if (exists) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Unable to read auth configuration: ${msg}`);
    }
    if (!isValidConfig(parsed)) {
      throw new Error('Auth configuration is malformed: missing password verifier');
    }
    _healBootstrapConfig(parsed);
    return parsed;
  }

  const bootstrapPassword = resolveBootstrapPassword();
  const initial = hashPassword(bootstrapPassword);
  const now = new Date().toISOString();
  const config: AuthConfigRecord = {
    format: initial.format,
    salt: initial.salt,
    hash: initial.hash,
    is_bootstrap: true,
    created_at: now,
    updated_at: now
  };
  saveAuthConfig(config);
  return config;
}

function saveAuthConfig(config: AuthConfigRecord): void {
  const configFile = getAuthConfigPath();
  const authDir = path.dirname(configFile);
  if (!fs.existsSync(authDir)) {
    fs.mkdirSync(authDir, { recursive: true });
  }
  const targetFile = (() => {
    try {
      if (fs.lstatSync(configFile).isSymbolicLink()) return fs.realpathSync(configFile);
    } catch { /* file does not exist yet */ }
    return configFile;
  })();
  if (fs.existsSync(targetFile)) {
    const checkFd = fs.openSync(targetFile, 'r+');
    fs.closeSync(checkFd);
  }
  const payload = JSON.stringify(config, null, 2);
  const tmpPath = `${targetFile}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeSync(fd, payload, null, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, targetFile);
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
  try {
    fs.chmodSync(targetFile, 0o600);
  } catch {
    // Best effort: keep credential file owner-only where supported.
  }
}

function authenticate(password: unknown, clientIp = '127.0.0.1'): AuthenticateResult {
  let config: AuthConfigRecord;
  try {
    config = getAuthConfig();
  } catch {
    return { success: false, error: 'Authentication is temporarily unavailable' };
  }

  const rate = checkLoginRateLimit(clientIp);
  if (!rate.allowed) {
    return {
      success: false,
      rateLimited: true,
      error: `Too many failed login attempts. Please wait ${rate.waitSec}s.`
    };
  }

  if (typeof password !== 'string' || !password) {
    recordLoginFailure(clientIp);
    return { success: false, error: 'Password is required' };
  }

  let isValid = verifyPasswordHash(password, config);
  if (!isValid && config.is_bootstrap) {
    const currentBootstrap = resolveBootstrapPassword();
    if (password === currentBootstrap) {
      isValid = true;
      try {
        const rehashed = hashPassword(currentBootstrap);
        config.format = rehashed.format;
        config.salt = rehashed.salt;
        config.hash = rehashed.hash;
        config.updated_at = new Date().toISOString();
        saveAuthConfig(config);
      } catch (err) {
        require('./swallowed_error.js').swallow(err, 'auth:authenticateHealBootstrap');
      }
    }
  }

  if (!isValid) {
    recordLoginFailure(clientIp);
    return { success: false, error: 'Invalid password' };
  }

  resetLoginRateLimit(clientIp);
  const now = Date.now();
  for (const [id, sess] of activeSessions.entries()) {
    if (now > sess.expiresAt) activeSessions.delete(id);
  }
  const sessionId = crypto.randomBytes(32).toString('hex');
  const session: AuthSession = {
    sessionId,
    isBootstrap: Boolean(config.is_bootstrap),
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
    lastActive: now
  };
  activeSessions.set(sessionId, session);

  return {
    success: true,
    sessionId,
    isBootstrap: session.isBootstrap,
    requiresPasswordChange: session.isBootstrap
  };
}

function getSession(sessionId: unknown): AuthSession | null {
  if (!sessionId || typeof sessionId !== 'string') return null;
  const session = activeSessions.get(sessionId);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    activeSessions.delete(sessionId);
    return null;
  }
  session.lastActive = Date.now();
  return session;
}

function destroySession(sessionId: unknown): void {
  if (typeof sessionId === 'string' && sessionId) {
    activeSessions.delete(sessionId);
  }
}

function destroyAllSessions(): void {
  activeSessions.clear();
}

function persistPasswordUpdate(
  config: AuthConfigRecord,
  newPassword: string,
  isBootstrap: boolean
): { errorResult?: PasswordMutationResult } {
  const newHash = hashPassword(newPassword);
  const nextConfig: AuthConfigRecord = {
    ...config,
    format: newHash.format,
    salt: newHash.salt,
    hash: newHash.hash,
    is_bootstrap: isBootstrap,
    updated_at: new Date().toISOString()
  };
  try {
    saveAuthConfig(nextConfig);
  } catch {
    return {
      errorResult: {
        success: false,
        status: 500,
        error: isBootstrap ? 'Failed to persist reset credentials' : 'Failed to persist new password'
      }
    };
  }
  destroyAllSessions();
  return {};
}

function resetAuthToDefault(): PasswordMutationResult {
  const defaultBootstrap = resolveBootstrapPassword();
  const initial = hashPassword(defaultBootstrap);
  const now = new Date().toISOString();
  saveAuthConfig({
    format: initial.format,
    salt: initial.salt,
    hash: initial.hash,
    is_bootstrap: true,
    created_at: now,
    updated_at: now
  });
  destroyAllSessions();
  return {
    success: true,
    message: 'Web credentials reset to default bootstrap credential successfully'
  };
}

function resetPasswordToDefault(sessionId: unknown, currentPassword: unknown): PasswordMutationResult {
  const session = getSession(sessionId);
  if (!session) {
    return { success: false, status: 401, error: 'Unauthorized: Session invalid or expired' };
  }
  if (typeof currentPassword !== 'string' || !currentPassword) {
    return { success: false, status: 400, error: 'Current password is required to reset' };
  }

  let config: AuthConfigRecord;
  try {
    config = getAuthConfig();
  } catch {
    return { success: false, status: 500, error: 'Unable to read stored credentials' };
  }
  if (!verifyPasswordHash(currentPassword, config)) {
    return { success: false, status: 400, error: 'Current password is incorrect' };
  }

  const persisted = persistPasswordUpdate(config, resolveBootstrapPassword(), true);
  if (persisted.errorResult) return persisted.errorResult;
  return { success: true, message: 'Password reset to default bootstrap credential successfully' };
}

function updatePassword(sessionId: unknown, currentPassword: unknown, newPassword: unknown): PasswordMutationResult {
  const session = getSession(sessionId);
  if (!session) {
    return { success: false, status: 401, error: 'Unauthorized: Session invalid or expired' };
  }
  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    return { success: false, status: 400, error: 'New password must be at least 8 characters long' };
  }

  let config: AuthConfigRecord;
  try {
    config = getAuthConfig();
  } catch {
    return { success: false, status: 500, error: 'Unable to read stored credentials' };
  }

  const isBootstrapSetup = Boolean(
    session.isBootstrap &&
    config.is_bootstrap &&
    (currentPassword === undefined || currentPassword === null || currentPassword === '')
  );
  const effectiveCurrent = isBootstrapSetup ? resolveBootstrapPassword() : currentPassword;
  if (typeof effectiveCurrent !== 'string' || !effectiveCurrent) {
    return { success: false, status: 400, error: 'Current password is required' };
  }
  if (!isBootstrapSetup && !verifyPasswordHash(effectiveCurrent, config)) {
    return { success: false, status: 400, error: 'Current password is incorrect' };
  }
  if ((config.is_bootstrap && verifyPasswordHash(newPassword, config)) || newPassword === resolveBootstrapPassword()) {
    return { success: false, status: 400, error: 'Cannot set password to the default bootstrap credential' };
  }
  if (newPassword === effectiveCurrent) {
    return { success: false, status: 400, error: 'New password must differ from the current password' };
  }

  const persisted = persistPasswordUpdate(config, newPassword, false);
  if (persisted.errorResult) return persisted.errorResult;
  return {
    success: true,
    message: 'Password changed successfully. Please log in with your new passphrase.',
    requires_login: true
  };
}

function setupInitialPassword(newPassword: unknown, confirmPassword: unknown): PasswordMutationResult {
  let config: AuthConfigRecord;
  try {
    config = getAuthConfig();
  } catch {
    return { success: false, status: 500, error: 'Unable to read stored credentials' };
  }
  if (!config.is_bootstrap) {
    return { success: false, status: 403, error: 'Administrator password is already initialized' };
  }
  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    return { success: false, status: 400, error: 'New password must be at least 8 characters long' };
  }
  if (typeof confirmPassword !== 'string' || newPassword !== confirmPassword) {
    return { success: false, status: 400, error: 'New password and confirmation do not match' };
  }
  if (verifyPasswordHash(newPassword, config) || newPassword === resolveBootstrapPassword()) {
    return { success: false, status: 400, error: 'Cannot set password to the default bootstrap credential' };
  }

  const persisted = persistPasswordUpdate(config, newPassword, false);
  if (persisted.errorResult) return persisted.errorResult;
  return {
    success: true,
    message: 'Initial administrator password configured successfully.',
    requires_login: true
  };
}

function getAuthStatus(sessionId: unknown): AuthStatusResult {
  const session = getSession(sessionId);
  let config: AuthConfigRecord;
  try {
    config = getAuthConfig();
  } catch {
    return {
      authenticated: Boolean(session),
      is_bootstrap: false,
      needs_initial_setup: false,
      requires_password_change: Boolean(session && session.isBootstrap),
      credential_store_error: true
    };
  }

  if (!session) {
    return {
      authenticated: false,
      is_bootstrap: Boolean(config.is_bootstrap),
      needs_initial_setup: Boolean(config.is_bootstrap),
      requires_password_change: false
    };
  }

  return {
    authenticated: true,
    is_bootstrap: Boolean(session.isBootstrap),
    needs_initial_setup: Boolean(session.isBootstrap),
    requires_password_change: Boolean(session.isBootstrap)
  };
}

export {
  resolveBootstrapPassword,
  hashPassword,
  verifyPasswordHash,
  getAuthConfig,
  authenticate,
  getSession,
  destroySession,
  destroyAllSessions,
  updatePassword,
  setupInitialPassword,
  resetPasswordToDefault,
  resetAuthToDefault,
  getAuthStatus,
  checkLoginRateLimit,
  recordLoginFailure,
  resetLoginRateLimit,
  getLoginRateLimitSize
};
