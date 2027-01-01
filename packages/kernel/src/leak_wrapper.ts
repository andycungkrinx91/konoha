/**
 * Pre-model-sanitizing command wrapper (`konoha leak-check --wrap -- <cmd...>`).
 *
 * Executes a child command without shell interpolation, captures stdout/stderr,
 * verifies the sanitizer self-test, and runs `sanitizeToolResultFailClosed` on
 * BOTH streams BEFORE writing anything to output. If a credential is detected
 * or sanitization fails closed, raw stdout/stderr are NEVER emitted; the session
 * is latched and only a metadata-only incident notice is returned.
 */

import { spawnSync } from 'node:child_process';
import type { FailClosedIncidentNotice, SanitizeFinding } from '@konoha/primitives';
import {
  formatLeakIncidentNotice,
  getLeakFingerprintKey,
  getSessionLeakLatch,
  latchSessionOnLeak,
  sanitizeToolResultFailClosed
} from './leak_latch.js';
import { runSanitizerSelfTest } from './client_redaction_capabilities.js';

export interface WrappedCommandOptions {
  argv: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  sessionId?: string;
  latchDir?: string;
  maskPii?: boolean;
  timeoutMs?: number;
  enabled?: boolean;
}

export interface WrappedCommandResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  redacted: boolean;
  failClosed: boolean;
  findings: SanitizeFinding[];
  notice?: FailClosedIncidentNotice;
}

const DEFAULT_WRAP_TIMEOUT_MS = 60_000;

export function runSanitizedWrappedCommand(options: WrappedCommandOptions): WrappedCommandResult {
  const sessionId = (options.sessionId || process.env.KONOHA_SESSION_ID || process.env.ANTIGRAVITY_CONVERSATION_ID || 'wrapped_cli').trim();
  const latchDir = options.latchDir;
  const cmdDisplay = options.argv[0] || 'unknown';

  // Fail closed if the session is already quarantined.
  const existingLatch = getSessionLeakLatch(sessionId, { latchDir });
  if (existingLatch) {
    const notice = formatLeakIncidentNotice({
      sessionId,
      toolName: `leak-check:wrap:${cmdDisplay}`,
      findings: existingLatch.findings,
      latched: true,
      failClosed: true,
      reason: 'session_quarantined',
      latchedAt: existingLatch.latchedAt
    });
    return {
      ok: false,
      exitCode: 2,
      stdout: JSON.stringify(notice, null, 2),
      stderr: '',
      redacted: true,
      failClosed: true,
      findings: existingLatch.findings,
      notice
    };
  }

  if (!Array.isArray(options.argv) || options.argv.length === 0 || !String(options.argv[0] || '').trim()) {
    const notice = formatLeakIncidentNotice({
      sessionId,
      toolName: 'leak-check:wrap',
      findings: [],
      latched: false,
      failClosed: true,
      reason: 'missing_wrapped_command'
    });
    return {
      ok: false,
      exitCode: 2,
      stdout: JSON.stringify(notice, null, 2),
      stderr: '',
      redacted: false,
      failClosed: true,
      findings: [],
      notice
    };
  }

  const enabled = options.enabled !== undefined
    ? options.enabled
    : process.env.KONOHA_RESULT_SANITIZER_DISABLED !== '1';

  const selfTest = enabled ? runSanitizerSelfTest() : { ok: false, checkedAt: new Date().toISOString(), reason: 'sanitizer_disabled' };
  if (!selfTest.ok) {
    const latch = latchSessionOnLeak({
      sessionId,
      toolName: `leak-check:wrap:${cmdDisplay}`,
      findings: [],
      reason: selfTest.reason || 'sanitizer_self_test_failed',
      latchDir
    });
    const notice = formatLeakIncidentNotice({
      sessionId,
      toolName: `leak-check:wrap:${cmdDisplay}`,
      findings: latch.findings,
      latched: true,
      failClosed: true,
      reason: selfTest.reason || 'sanitizer_self_test_failed',
      latchedAt: latch.latchedAt
    });
    return {
      ok: false,
      exitCode: 2,
      stdout: JSON.stringify(notice, null, 2),
      stderr: '',
      redacted: true,
      failClosed: true,
      findings: [],
      notice
    };
  }

  const [bin, ...args] = options.argv;
  const child = spawnSync(bin, args, {
    cwd: options.cwd || process.cwd(),
    env: options.env || process.env,
    encoding: 'utf8',
    shell: false,
    timeout: options.timeoutMs ?? DEFAULT_WRAP_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024
  });

  const rawStdout = typeof child.stdout === 'string' ? child.stdout : '';
  const rawStderr = typeof child.stderr === 'string' ? child.stderr : (child.error ? child.error.message : '');
  const fpKey = getLeakFingerprintKey({ latchDir });

  const outSan = sanitizeToolResultFailClosed(rawStdout, {
    toolName: `leak-check:wrap:${bin}`,
    sessionId,
    fingerprintKey: fpKey,
    maskPii: options.maskPii === true,
    replaceOnLeak: true,
    enabled
  });
  const errSan = sanitizeToolResultFailClosed(rawStderr, {
    toolName: `leak-check:wrap:${bin}`,
    sessionId,
    fingerprintKey: fpKey,
    maskPii: options.maskPii === true,
    replaceOnLeak: true,
    enabled
  });

  const combinedFindings = [...outSan.findings, ...errSan.findings];
  if (outSan.failClosed || errSan.failClosed || outSan.leakDetected || errSan.leakDetected) {
    const reason = (outSan.failClosed || errSan.failClosed)
      ? (outSan.reason || errSan.reason || 'sanitizer_fail_closed')
      : 'credential_leak_detected';
    const latch = latchSessionOnLeak({
      sessionId,
      toolName: `leak-check:wrap:${bin}`,
      findings: combinedFindings,
      reason,
      latchDir
    });
    const notice = formatLeakIncidentNotice({
      sessionId,
      toolName: `leak-check:wrap:${bin}`,
      findings: latch.findings,
      latched: true,
      failClosed: true,
      reason,
      latchedAt: latch.latchedAt
    });
    return {
      ok: false,
      exitCode: 2,
      stdout: JSON.stringify(notice, null, 2),
      stderr: '',
      redacted: true,
      failClosed: true,
      findings: latch.findings,
      notice
    };
  }

  const exitCode = typeof child.status === 'number' ? child.status : 1;
  return {
    ok: exitCode === 0,
    exitCode,
    stdout: typeof outSan.value === 'string' ? outSan.value : '',
    stderr: typeof errSan.value === 'string' ? errSan.value : '',
    redacted: false,
    failClosed: false,
    findings: []
  };
}
