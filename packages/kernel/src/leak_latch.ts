/**
 * Session Quarantine Latch & Keyed Fingerprint Key Management (@konoha/kernel).
 *
 * Persists metadata-only session quarantine records under ~/.konoha/tmp/leak_latches
 * (or an explicit/isolated directory) and NEVER stores raw secret values.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  FailClosedIncidentNotice,
  FailClosedSanitizeOptions,
  FailClosedSanitizeResult,
  SanitizeFinding,
  SanitizeOutcome,
  SanitizeResultOptions
} from '@konoha/primitives';
import { loadPrimitives } from './primitives_bridge.js';

export interface SessionLeakLatchRecord {
  schemaVersion: 1;
  sessionId: string;
  latchedAt: string;
  toolName: string;
  reason: string;
  findings: SanitizeFinding[];
}

export interface LeakLatchOptions {
  latchDir?: string;
}

export interface LatchSessionInput extends LeakLatchOptions {
  sessionId: string;
  toolName: string;
  findings: readonly SanitizeFinding[];
  reason?: string;
  latchedAt?: string;
}

export interface ClearLeakLatchResult {
  cleared: number;
  sessionIds: string[];
}

export interface FormatLeakIncidentInput {
  sessionId?: string | null;
  toolName?: string;
  findings?: readonly SanitizeFinding[];
  latched?: boolean;
  failClosed?: boolean;
  reason?: string;
  latchedAt?: string;
  timestamp?: string;
}

const LATCH_FILE_PREFIX = 'latch_';
const LATCH_FILE_SUFFIX = '.json';
const FINGERPRINT_KEY_FILENAME = '.fingerprint_key';

export function resolveKonohaTmpRoot(): string {
  const explicitKonoha = (process.env.KONOHA_HOME || '').trim();
  if (explicitKonoha) return path.join(path.resolve(explicitKonoha), 'tmp');
  const home = (process.env.HOME && process.env.HOME.trim())
    || (process.env.USERPROFILE && process.env.USERPROFILE.trim())
    || os.homedir();
  return path.join(path.resolve(home), '.konoha', 'tmp');
}

export function resolveLeakLatchDir(opts: LeakLatchOptions = {}): string {
  if (opts.latchDir && opts.latchDir.trim()) return path.resolve(opts.latchDir.trim());
  const envDir = (process.env.KONOHA_LEAK_LATCH_DIR || '').trim();
  if (envDir) return path.resolve(envDir);
  return path.join(resolveKonohaTmpRoot(), 'leak_latches');
}

function normalizeSessionId(sessionId: string): string {
  const trimmed = String(sessionId || '').trim();
  return trimmed || 'default';
}

function latchFilePath(latchDir: string, sessionId: string): string {
  const digest = crypto.createHash('sha256').update(normalizeSessionId(sessionId)).digest('hex').slice(0, 32);
  return path.join(latchDir, `${LATCH_FILE_PREFIX}${digest}${LATCH_FILE_SUFFIX}`);
}

function stripFindingsToMetadataOnly(findings: readonly SanitizeFinding[] | undefined): SanitizeFinding[] {
  if (!Array.isArray(findings)) return [];
  const out: SanitizeFinding[] = [];
  for (const entry of findings) {
    if (!entry || typeof entry !== 'object') continue;
    const type = typeof entry.type === 'string' && entry.type.trim() ? entry.type.trim() : 'unknown';
    const count = typeof entry.count === 'number' && Number.isInteger(entry.count) && entry.count > 0 ? entry.count : 1;
    const timestamp = typeof entry.timestamp === 'string' && entry.timestamp.trim() ? entry.timestamp.trim() : new Date().toISOString();
    const fingerprint = typeof entry.fingerprint === 'string' && entry.fingerprint.startsWith('hmac-sha256:')
      ? entry.fingerprint
      : 'hmac-sha256:unavailable';
    out.push({ type, count, timestamp, fingerprint });
  }
  return out;
}

function ensurePrivateDir(dirPath: string): void {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
}

function assertNotSymlink(filePath: string): void {
  if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) {
    throw new Error(`Refusing to operate on symlinked security file: ${filePath}`);
  }
}

/**
 * Retrieve or initialize the local keyed HMAC-SHA256 fingerprint secret.
 * Never returns or logs raw scanned secrets.
 */
export function getLeakFingerprintKey(opts: LeakLatchOptions = {}): string {
  const envKey = (process.env.KONOHA_LEAK_FINGERPRINT_KEY || '').trim();
  if (envKey) return envKey;

  const dir = resolveLeakLatchDir(opts);
  const keyPath = path.join(dir, FINGERPRINT_KEY_FILENAME);
  try {
    ensurePrivateDir(dir);
    assertNotSymlink(keyPath);
    if (fs.existsSync(keyPath)) {
      const existing = fs.readFileSync(keyPath, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const freshKey = crypto.randomBytes(32).toString('hex');
    try {
      fs.writeFileSync(keyPath, `${freshKey}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      return freshKey;
    } catch (writeErr) {
      if ((writeErr as NodeJS.ErrnoException | null)?.code === 'EEXIST') {
        assertNotSymlink(keyPath);
        const raced = fs.readFileSync(keyPath, 'utf8').trim();
        if (raced.length >= 32) return raced;
      }
      throw writeErr;
    }
  } catch {
    return crypto.createHash('sha256').update(`konoha-ephemeral-hmac:${process.pid}:${dir}`).digest('hex');
  }
}

/** Bridge @konoha/primitives sanitizeResult with default local HMAC key. */
export function sanitizeResult<T>(input: T, options: SanitizeResultOptions = {}): SanitizeOutcome<T> {
  const fingerprintKey = options.fingerprintKey || getLeakFingerprintKey();
  return loadPrimitives().sanitizeResult(input, { ...options, fingerprintKey });
}

/** Bridge @konoha/primitives fail-closed result sanitizer with default local HMAC key. */
export function sanitizeToolResultFailClosed<T>(
  input: T,
  options: FailClosedSanitizeOptions = {}
): FailClosedSanitizeResult<T> {
  const fingerprintKey = options.fingerprintKey || getLeakFingerprintKey();
  return loadPrimitives().sanitizeToolResultFailClosed(input, { ...options, fingerprintKey });
}

function mergeFindings(
  existing: readonly SanitizeFinding[],
  incoming: readonly SanitizeFinding[]
): SanitizeFinding[] {
  const map = new Map<string, SanitizeFinding>();
  for (const item of [...existing, ...incoming]) {
    const key = `${item.type}:${item.fingerprint}`;
    const prev = map.get(key);
    if (prev) {
      prev.count += item.count;
      prev.timestamp = item.timestamp;
    } else {
      map.set(key, { ...item });
    }
  }
  return Array.from(map.values());
}

/** Persist a metadata-only quarantine latch for the given session. */
export function latchSessionOnLeak(input: LatchSessionInput): SessionLeakLatchRecord {
  const sessionId = normalizeSessionId(input.sessionId);
  const latchDir = resolveLeakLatchDir(input);
  ensurePrivateDir(latchDir);

  const filePath = latchFilePath(latchDir, sessionId);
  assertNotSymlink(filePath);

  const previous = getSessionLeakLatch(sessionId, { latchDir });
  const incomingFindings = stripFindingsToMetadataOnly(input.findings);
  const mergedFindings = previous
    ? mergeFindings(previous.findings, incomingFindings)
    : incomingFindings;

  const record: SessionLeakLatchRecord = {
    schemaVersion: 1,
    sessionId,
    latchedAt: previous?.latchedAt || input.latchedAt || new Date().toISOString(),
    toolName: String(input.toolName || previous?.toolName || 'unknown'),
    reason: String(input.reason || 'credential_leak_detected'),
    findings: mergedFindings
  };

  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { /* ignore cleanup failure */ }
    throw err;
  }
  return record;
}

function parseLatchFile(filePath: string, fallbackSessionId: string): SessionLeakLatchRecord {
  assertNotSymlink(filePath);
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<SessionLeakLatchRecord> | null;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.sessionId !== 'string') {
    throw new Error('Malformed session leak latch file');
  }
  return {
    schemaVersion: 1,
    sessionId: parsed.sessionId || fallbackSessionId,
    latchedAt: typeof parsed.latchedAt === 'string' && parsed.latchedAt ? parsed.latchedAt : new Date().toISOString(),
    toolName: typeof parsed.toolName === 'string' && parsed.toolName ? parsed.toolName : 'unknown',
    reason: typeof parsed.reason === 'string' && parsed.reason ? parsed.reason : 'credential_leak_detected',
    findings: stripFindingsToMetadataOnly(parsed.findings)
  };
}

/** Read a session's quarantine latch. Fails closed if a latch file exists but is corrupt. */
export function getSessionLeakLatch(
  sessionId: string,
  opts: LeakLatchOptions = {}
): SessionLeakLatchRecord | null {
  const normId = normalizeSessionId(sessionId);
  const latchDir = resolveLeakLatchDir(opts);
  const filePath = latchFilePath(latchDir, normId);
  if (!fs.existsSync(filePath)) return null;
  try {
    return parseLatchFile(filePath, normId);
  } catch {
    return {
      schemaVersion: 1,
      sessionId: normId,
      latchedAt: new Date().toISOString(),
      toolName: 'unknown',
      reason: 'corrupt_latch_file',
      findings: []
    };
  }
}

/** List all active metadata-only session quarantine latches. */
export function listSessionLeakLatches(opts: LeakLatchOptions = {}): SessionLeakLatchRecord[] {
  const latchDir = resolveLeakLatchDir(opts);
  if (!fs.existsSync(latchDir)) return [];
  const records: SessionLeakLatchRecord[] = [];
  for (const entry of fs.readdirSync(latchDir)) {
    if (!entry.startsWith(LATCH_FILE_PREFIX) || !entry.endsWith(LATCH_FILE_SUFFIX)) continue;
    const fullPath = path.join(latchDir, entry);
    try {
      records.push(parseLatchFile(fullPath, entry));
    } catch {
      records.push({
        schemaVersion: 1,
        sessionId: entry,
        latchedAt: new Date().toISOString(),
        toolName: 'unknown',
        reason: 'corrupt_latch_file',
        findings: []
      });
    }
  }
  return records.sort((a, b) => a.latchedAt.localeCompare(b.latchedAt));
}

/** Explicitly clear a single session latch (or all latches when sessionId is omitted). */
export function clearSessionLeakLatch(
  sessionId?: string,
  opts: LeakLatchOptions = {}
): ClearLeakLatchResult {
  const latchDir = resolveLeakLatchDir(opts);
  if (!fs.existsSync(latchDir)) {
    return { cleared: 0, sessionIds: [] };
  }

  if (sessionId && sessionId.trim()) {
    const normId = normalizeSessionId(sessionId);
    const filePath = latchFilePath(latchDir, normId);
    if (!fs.existsSync(filePath)) return { cleared: 0, sessionIds: [] };
    assertNotSymlink(filePath);
    fs.unlinkSync(filePath);
    return { cleared: 1, sessionIds: [normId] };
  }

  const clearedIds: string[] = [];
  for (const entry of fs.readdirSync(latchDir)) {
    if (!entry.startsWith(LATCH_FILE_PREFIX) || !entry.endsWith(LATCH_FILE_SUFFIX)) continue;
    const fullPath = path.join(latchDir, entry);
    try {
      const rec = parseLatchFile(fullPath, entry);
      clearedIds.push(rec.sessionId);
    } catch {
      clearedIds.push(entry);
    }
    assertNotSymlink(fullPath);
    fs.unlinkSync(fullPath);
  }
  return { cleared: clearedIds.length, sessionIds: clearedIds };
}

/** Build a safe, metadata-only incident notice for MCP/subagent/CLI callers. */
export function formatLeakIncidentNotice(input: FormatLeakIncidentInput): FailClosedIncidentNotice & { latched_at?: string } {
  const findings = stripFindingsToMetadataOnly(input.findings);
  const timestamp = input.timestamp || new Date().toISOString();
  const reason = input.reason || (input.latched ? 'session_quarantined' : 'credential_leak_detected');
  const incident: FailClosedIncidentNotice['incident'] =
    reason === 'credential_leak_detected' || reason === 'session_quarantined'
      ? 'credential_leak_detected'
      : 'sanitizer_fail_closed';
  const sessionId = input.sessionId ? String(input.sessionId) : undefined;
  const clearHint = sessionId
    ? `konoha leak-check --clear-latch ${sessionId}`
    : 'konoha leak-check --clear-latch';
  const guidance = reason === 'session_quarantined'
    ? `Session is quarantined after an earlier credential leak detection. Rotate exposed secrets, inspect local artifacts with \`konoha leak-check\`, and clear the latch with \`${clearHint}\`.`
    : incident === 'credential_leak_detected'
      ? `Raw tool output was withheld and this session has been quarantined. Rotate exposed secrets, inspect local artifacts with \`konoha leak-check\`, and clear the latch with \`${clearHint}\`.`
      : 'Raw tool output was withheld fail-closed because result sanitization could not complete safely.';

  return {
    ok: false,
    fail_closed: true,
    quarantined: input.latched !== false,
    incident,
    reason,
    ...(input.toolName ? { tool: input.toolName } : {}),
    ...(sessionId ? { session_id: sessionId } : {}),
    ...(input.latchedAt ? { latched_at: input.latchedAt } : {}),
    findings,
    timestamp,
    guidance
  };
}
