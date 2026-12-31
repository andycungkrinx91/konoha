/**
 * Fail-closed wrapper and shape validation for @konoha/primitives result sanitization.
 */

import {
  SanitizerTimeoutError,
  sanitizeResult,
  type SanitizeFinding,
  type SanitizeOutcome,
  type SanitizeResultOptions
} from './result_sanitizer.js';

export interface FailClosedIncidentNotice {
  ok: false;
  fail_closed: true;
  quarantined: boolean;
  incident: 'credential_leak_detected' | 'sanitizer_fail_closed';
  reason: string;
  tool?: string;
  session_id?: string;
  findings: SanitizeFinding[];
  timestamp: string;
  guidance: string;
}

export interface FailClosedSanitizeOptions extends SanitizeResultOptions {
  toolName?: string;
  sessionId?: string;
  timeoutMs?: number;
  strictJsonString?: boolean;
  expectedShape?: 'any' | 'json_string' | 'mcp_content';
  replaceOnLeak?: boolean;
  sanitizerImpl?: (input: unknown, opts: SanitizeResultOptions) => SanitizeOutcome<unknown>;
}

export interface FailClosedSanitizeResult<T = unknown> {
  ok: boolean;
  failClosed: boolean;
  leakDetected: boolean;
  value: T | FailClosedIncidentNotice;
  findings: SanitizeFinding[];
  reason?: string;
}

const DEFAULT_TIMEOUT_MS = 2_000;

function buildIncidentNotice(params: {
  incident: 'credential_leak_detected' | 'sanitizer_fail_closed';
  reason: string;
  quarantined: boolean;
  toolName?: string;
  sessionId?: string;
  findings: SanitizeFinding[];
  timestamp: string;
}): FailClosedIncidentNotice {
  const guidance = params.incident === 'credential_leak_detected'
    ? 'Raw tool output was withheld because credential material was detected. Rotate any exposed secret, inspect artifacts with `konoha leak-check`, and clear the session latch with `konoha leak-check --clear-latch`.'
    : 'Raw tool output was withheld fail-closed because result sanitization could not complete safely. Inspect local runtime diagnostics before retrying.';
  return {
    ok: false,
    fail_closed: true,
    quarantined: params.quarantined,
    incident: params.incident,
    reason: params.reason,
    ...(params.toolName ? { tool: params.toolName } : {}),
    ...(params.sessionId ? { session_id: params.sessionId } : {}),
    findings: params.findings,
    timestamp: params.timestamp,
    guidance
  };
}

function isValidFindingEntry(entry: unknown): entry is SanitizeFinding {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const rec = entry as Record<string, unknown>;
  return (
    typeof rec.type === 'string' && rec.type.length > 0 &&
    typeof rec.count === 'number' && Number.isInteger(rec.count) && rec.count > 0 &&
    typeof rec.timestamp === 'string' && rec.timestamp.length > 0 &&
    typeof rec.fingerprint === 'string' && rec.fingerprint.startsWith('hmac-sha256:') && rec.fingerprint.length >= 24
  );
}

function isValidReplacementShape(
  input: unknown,
  outcome: unknown,
  strictJsonString: boolean
): outcome is SanitizeOutcome<unknown> {
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) return false;
  const rec = outcome as Record<string, unknown>;
  if (typeof rec.redacted !== 'boolean') return false;
  if (typeof rec.totalHits !== 'number' || !Number.isFinite(rec.totalHits) || rec.totalHits < 0) return false;
  if (!Array.isArray(rec.findings) || !rec.findings.every(isValidFindingEntry)) return false;
  if (rec.redacted && rec.findings.length === 0) return false;

  const sanitized = rec.sanitized;
  if (typeof input === 'string') {
    if (typeof sanitized !== 'string') return false;
    if (strictJsonString) {
      try {
        JSON.parse(sanitized);
      } catch {
        return false;
      }
    }
    return true;
  }
  if (Array.isArray(input)) return Array.isArray(sanitized);
  if (input !== null && typeof input === 'object') {
    return sanitized !== null && typeof sanitized === 'object' && !Array.isArray(sanitized);
  }
  return typeof sanitized === typeof input;
}

function isValidMcpContentWrapper(input: unknown): boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const content = (input as Record<string, unknown>).content;
  if (!Array.isArray(content)) return false;
  return content.every((item) => Boolean(item) && typeof item === 'object' && !Array.isArray(item) && typeof (item as Record<string, unknown>).type === 'string');
}

/**
 * Fail-closed wrapper around `sanitizeResult`.
 *
 * If the sanitizer is disabled, throws, times out, receives a corrupt wrapper shape,
 * or produces an invalid replacement shape, raw output is NEVER returned — a safe
 * metadata-only fail-closed incident notice is returned instead.
 */
export function sanitizeToolResultFailClosed<T>(
  input: T,
  options: FailClosedSanitizeOptions = {}
): FailClosedSanitizeResult<T> {
  const timestamp = options.timestamp || new Date().toISOString();
  const strictJsonString = options.strictJsonString === true || options.expectedShape === 'json_string';
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : DEFAULT_TIMEOUT_MS;

  const makeFailClosed = (reason: string): FailClosedSanitizeResult<T> => ({
    ok: false,
    failClosed: true,
    leakDetected: false,
    value: buildIncidentNotice({
      incident: 'sanitizer_fail_closed',
      reason,
      quarantined: true,
      toolName: options.toolName,
      sessionId: options.sessionId,
      findings: [],
      timestamp
    }),
    findings: [],
    reason
  });

  if (options.enabled === false) {
    return makeFailClosed('sanitizer_disabled');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return makeFailClosed('sanitizer_timeout');
  }
  if (strictJsonString) {
    if (typeof input !== 'string') return makeFailClosed('unparseable_wrapper_shape');
    try {
      JSON.parse(input);
    } catch {
      return makeFailClosed('unparseable_wrapper_shape');
    }
  }
  if (options.expectedShape === 'mcp_content' && !isValidMcpContentWrapper(input)) {
    return makeFailClosed('corrupt_wrapper_shape');
  }

  const deadlineMs = Date.now() + timeoutMs;
  const runImpl = options.sanitizerImpl ?? sanitizeResult;
  let outcome: unknown;
  try {
    outcome = runImpl(input, {
      fingerprintKey: options.fingerprintKey,
      exactSecrets: options.exactSecrets,
      maskPii: options.maskPii,
      maxDepth: options.maxDepth,
      timestamp,
      deadlineMs
    });
  } catch (err) {
    if (err instanceof SanitizerTimeoutError) {
      return makeFailClosed('sanitizer_timeout');
    }
    return makeFailClosed('sanitizer_threw');
  }

  if (Date.now() > deadlineMs) {
    return makeFailClosed('sanitizer_timeout');
  }
  if (!isValidReplacementShape(input, outcome, strictJsonString)) {
    return makeFailClosed('invalid_replacement_shape');
  }

  if (outcome.redacted) {
    if (options.replaceOnLeak) {
      return {
        ok: false,
        failClosed: false,
        leakDetected: true,
        value: buildIncidentNotice({
          incident: 'credential_leak_detected',
          reason: 'credential_leak_detected',
          quarantined: true,
          toolName: options.toolName,
          sessionId: options.sessionId,
          findings: outcome.findings,
          timestamp
        }),
        findings: outcome.findings,
        reason: 'credential_leak_detected'
      };
    }
    return {
      ok: true,
      failClosed: false,
      leakDetected: true,
      value: outcome.sanitized as T,
      findings: outcome.findings,
      reason: 'credential_leak_detected'
    };
  }

  return {
    ok: true,
    failClosed: false,
    leakDetected: false,
    value: outcome.sanitized as T,
    findings: []
  };
}

export interface SanitizerSelfTestResult {
  ok: boolean;
  checkedAt: string;
  reason?: string;
}

/**
 * Deterministic startup/health self-test verifying that the shared sanitizer
 * catches synthetic secrets, preserves benign SHA/UUID/digest controls, and
 * fails closed when disabled.
 */
export function runSanitizerSelfTest(): SanitizerSelfTestResult {
  const checkedAt = new Date().toISOString();
  try {
    const synthToken = ['sk', 'proj', 'SynthSelfTest0123456789ABCDEF'].join('-');
    const synthPairVal = ['synth', 'Pair', 'Secret9876543210'].join('_');
    const benignCommit = '8705e330204eaa9cae7381681896141261af02a0';
    const benignUuid = '550e8400-e29b-41d4-a716-446655440000';
    const benignDigest = 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

    const secretCheck = sanitizeResult(
      { token: synthToken, pair: { name: 'API_SECRET', value: synthPairVal } },
      { fingerprintKey: 'konoha-self-test-key', timestamp: checkedAt }
    );
    const serializedSecret = JSON.stringify(secretCheck.sanitized);
    if (!secretCheck.redacted || secretCheck.findings.length < 2) {
      return { ok: false, checkedAt, reason: 'self_test_secret_not_detected' };
    }
    if (serializedSecret.includes(synthToken) || serializedSecret.includes(synthPairVal)) {
      return { ok: false, checkedAt, reason: 'self_test_raw_secret_retained' };
    }
    if (!secretCheck.findings.every((f) => f.fingerprint.startsWith('hmac-sha256:'))) {
      return { ok: false, checkedAt, reason: 'self_test_invalid_fingerprint' };
    }

    const benignCheck = sanitizeResult(
      { commit: benignCommit, uuid: benignUuid, digest: benignDigest },
      { fingerprintKey: 'konoha-self-test-key', timestamp: checkedAt }
    );
    if (benignCheck.redacted || benignCheck.sanitized.commit !== benignCommit || benignCheck.sanitized.uuid !== benignUuid) {
      return { ok: false, checkedAt, reason: 'self_test_benign_false_positive' };
    }

    const failClosedCheck = sanitizeToolResultFailClosed(synthToken, { enabled: false, timestamp: checkedAt });
    if (!failClosedCheck.failClosed || JSON.stringify(failClosedCheck.value).includes(synthToken)) {
      return { ok: false, checkedAt, reason: 'self_test_fail_closed_broken' };
    }

    return { ok: true, checkedAt };
  } catch (err) {
    return {
      ok: false,
      checkedAt,
      reason: `self_test_exception:${err instanceof Error ? err.message : String(err)}`
    };
  }
}
