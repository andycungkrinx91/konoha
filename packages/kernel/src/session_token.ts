'use strict';

import fs = require('node:fs');
import path = require('node:path');
import crypto = require('node:crypto');
import configAccess = require('./config_access.js');

interface PathsLib {
  SKILLS_DB_DIR: string;
}

const { SKILLS_DB_DIR } = configAccess.loadBinLib<PathsLib>('paths');

export const TOKEN_FILE_NAME = 'web_token';
export const SESSION_TOKEN_BYTES = 32;

/** Return the on-disk path storing the local Konoha web/HITL session token. */
export function getTokenFilePath(): string {
  return path.join(SKILLS_DB_DIR, TOKEN_FILE_NAME);
}

/** Generate a fresh 256-bit lowercase hex session token (64 hex characters). */
export function generateSessionToken(): string {
  return crypto.randomBytes(SESSION_TOKEN_BYTES).toString('hex');
}

/** Persist the session token with restrictive mode 0600 permissions. */
export function persistSessionToken(token: string): boolean {
  const tokenFile = getTokenFilePath();
  try {
    if (!fs.existsSync(SKILLS_DB_DIR)) fs.mkdirSync(SKILLS_DB_DIR, { recursive: true });
    fs.writeFileSync(tokenFile, token, { encoding: 'utf8', mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** Read the persisted session token or null when missing/empty. */
export function readSessionToken(): string | null {
  try {
    const token = fs.readFileSync(getTokenFilePath(), 'utf8').trim();
    return token || null;
  } catch {
    return null;
  }
}

/** Return the persisted token and its file age in milliseconds, or null when absent/invalid. */
export function readPersistedTokenAgeMs(): { token: string; ageMs: number } | null {
  try {
    const tokenFile = getTokenFilePath();
    if (!fs.existsSync(tokenFile)) return null;
    const cached = fs.readFileSync(tokenFile, 'utf8').trim();
    if (!cached || cached.length < 16) return null;
    return { token: cached, ageMs: Math.max(0, Date.now() - fs.statSync(tokenFile).mtimeMs) };
  } catch {
    return null;
  }
}
