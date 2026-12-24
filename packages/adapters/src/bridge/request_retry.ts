/**
 * Same-provider retry before the first byte reaches the client.
 *
 * A chat/completions POST is not idempotent: the provider may have already
 * executed and billed the request. So a retry is only allowed when it is
 * provable the provider never processed the request (never connected, DNS never
 * resolved, or an explicit run-budget rejection). Errors that arrive AFTER the
 * request body was fully transmitted are indeterminate and must never be
 * retried — retrying them would double-charge the caller.
 *
 * Every retry re-sends the SAME bridge, the SAME model string and the SAME
 * body. This module never substitutes a model or falls back to another provider.
 */

import * as http from 'node:http';
import * as https from 'node:https';
import type { Readable } from 'node:stream';
import { getPreferredTlsEcdhCurve } from '@konoha/kernel';
import { httpAgent } from './gateway_router';

const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 250;
const MAX_BACKOFF_MS = 2000;
const RETRY_JITTER_RATIO = 0.25;
const DEFAULT_MAX_RETRY_BUDGET_MS = 120000;
const DEFAULT_REQUEST_TIMEOUT_MS = 60000;

// Connection refused: the TCP handshake never completed, so zero requests
// reached the provider.
const RETRYABLE_TRANSPORT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN'
]);

// Server-side availability signals the provider itself reports; the request was
// rejected before completion, not silently consumed.
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

// Deliberately NOT retryable: the request body was already on the wire, so the
// provider may have processed and billed it.
const INDETERMINATE_TRANSPORT_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ECONNABORTED',
  'ESOCKETTIMEDOUT'
]);

export interface RetryBudgetsSnapshot {
  maxAttempts: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
  maxRetryBudgetMs: number;
}

export interface RetryCapabilityReport {
  maxAttempts: number;
  retryableTransportCodes: string[];
  retryableHttpStatuses: number[];
  indeterminateTransportCodes: string[];
}

export interface FlushableResponse {
  headersSent?: boolean;
  writableEnded?: boolean;
}

export interface BackoffOptions {
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

export interface TransportErrorLike {
  code?: string | null;
  errno?: string | null;
}

export interface ClassifyRetryInput {
  attempt: number;
  maxAttempts?: number;
  res?: FlushableResponse | null;
  error?: TransportErrorLike | null;
  statusCode?: number;
  retryAfter?: string | number | null;
}

export interface RetryDecision {
  attempts: number;
  statusCode: number | null;
  code: string | null;
  retryAfter: string | number | null;
  retry: boolean;
  reason: string;
  exhausted: boolean;
  upstreamMessage?: string | null;
}

export interface ExhaustedErrorEnvelope {
  error: {
    message: string;
    type: 'upstream_error';
    attempts_made: number;
    max_attempts: number;
    final_status: number | null;
    final_transport_code: string | null;
    retry_exhausted: boolean;
    retry_suppressed_reason: string | null;
    upstream_message: string;
  };
}

export interface RetryRecord {
  attempt: number;
  reason: string;
  delay_ms: number;
  delay_source: 'backoff' | 'retry_after';
  status: number | null;
  code: string | null;
}

export type DispatchAttemptOutcome =
  | {
      kind: 'response';
      attempt: number;
      statusCode: number | undefined;
      retryAfter: string | undefined;
      body: http.IncomingMessage;
    }
  | {
      kind: 'error';
      attempt: number;
      code: string | null;
      error: Error & TransportErrorLike;
    };

export type DispatchAttemptFn = (
  attemptNumber: number,
  url: string,
  headers: http.OutgoingHttpHeaders,
  body: string | Buffer | Uint8Array,
  signal?: AbortSignal | null
) => Promise<DispatchAttemptOutcome>;

export interface ForwardWithRetryOptions {
  url: string;
  headers: http.OutgoingHttpHeaders;
  body: string | Buffer | Uint8Array;
  res?: FlushableResponse | null;
  signal?: AbortSignal | null;
  maxAttempts?: number;
  maxRetryBudgetMs?: number;
  timeoutMs?: number;
  onRetry?: (info: { attempt: number; delayMs: number; source: 'backoff' | 'retry_after'; decision: RetryDecision }) => void;
  random?: () => number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  dispatch?: DispatchAttemptFn;
}

export interface ForwardWithRetryResult {
  delivered: boolean;
  attempts: number;
  retried: RetryRecord[];
  response?: DispatchAttemptOutcome;
  error?: ExhaustedErrorEnvelope & { retry_suppressed_reason: string };
}

function retryBudgets(): RetryBudgetsSnapshot {
  return {
    maxAttempts: MAX_ATTEMPTS,
    baseBackoffMs: BASE_BACKOFF_MS,
    maxBackoffMs: MAX_BACKOFF_MS,
    maxRetryBudgetMs: DEFAULT_MAX_RETRY_BUDGET_MS
  };
}

function capabilityReport(): RetryCapabilityReport {
  return {
    maxAttempts: MAX_ATTEMPTS,
    retryableTransportCodes: [...RETRYABLE_TRANSPORT_CODES].sort(),
    retryableHttpStatuses: [...RETRYABLE_HTTP_STATUSES].sort((a, b) => a - b),
    indeterminateTransportCodes: [...INDETERMINATE_TRANSPORT_CODES].sort()
  };
}

/**
 * True only for transport errors that prove no request reached the provider.
 * ECONNRESET / ETIMEDOUT are intentionally false: they are indeterminate.
 */
function isTransportRetryable(code: string | null | undefined): boolean {
  return typeof code === 'string' && RETRYABLE_TRANSPORT_CODES.has(code);
}

function isRetryableStatus(statusCode: number): boolean {
  return RETRYABLE_HTTP_STATUSES.has(statusCode);
}

function hasFlushed(res: FlushableResponse | null | undefined): boolean {
  if (!res) return false;
  if (typeof res.headersSent === 'boolean' && res.headersSent) return true;
  return Boolean(typeof res.writableEnded === 'boolean' && res.writableEnded);
}

/**
 * Exponential backoff from 250ms, capped at 2000ms, with +/-25% jitter.
 * `attemptNumber` is 1-based for the retry being scheduled.
 */
function computeBackoffDelay(
  attemptNumber: number,
  random: () => number = Math.random,
  options: BackoffOptions = {}
): number {
  const base = options.baseBackoffMs || BASE_BACKOFF_MS;
  const cap = options.maxBackoffMs || MAX_BACKOFF_MS;
  const exponential = base * Math.pow(2, Math.max(0, attemptNumber - 1));
  const bounded = Math.min(exponential, cap);
  const jitter = (random() * 2 - 1) * RETRY_JITTER_RATIO * bounded;
  return Math.max(0, Math.min(cap, Math.round(bounded + jitter)));
}

/**
 * Parse a Retry-After header (delta-seconds or HTTP-date) into milliseconds.
 * Returns null when absent or unparseable.
 */
function parseRetryAfterHeader(value: string | number | null | undefined, nowMs: number = Date.now()): number | null {
  if (value === undefined || value === null || value === '') return null;
  const raw = String(value).trim();
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const dateMs = Date.parse(raw);
  if (Number.isNaN(dateMs)) return null;
  return Math.max(0, dateMs - nowMs);
}

function computeRetryDelay(
  attemptNumber: number,
  retryAfterHeader: string | number | null | undefined,
  random?: () => number,
  options?: BackoffOptions
): { delayMs: number; source: 'backoff' | 'retry_after' } {
  const retryAfterMs = parseRetryAfterHeader(retryAfterHeader);
  const backoffMs = computeBackoffDelay(attemptNumber, random, options);
  if (retryAfterMs === null) return { delayMs: backoffMs, source: 'backoff' };
  return { delayMs: Math.max(retryAfterMs, backoffMs), source: 'retry_after' };
}

/**
 * Decide whether an attempt outcome is eligible for a same-provider retry.
 *
 * `hasFlushed` is the hard stop: once a byte reached the client the response is
 * already committed and nothing may be retried.
 */
function classifyRetryDecision({
  attempt,
  maxAttempts,
  res,
  error,
  statusCode,
  retryAfter
}: ClassifyRetryInput): RetryDecision {
  const attempts = Number.isInteger(attempt) ? attempt : 0;
  const exhausted = attempts >= (maxAttempts || MAX_ATTEMPTS);
  const code = error ? (error.code || error.errno || null) : null;
  const httpStatus = Number.isInteger(statusCode) ? (statusCode as number) : null;
  // Carry the upstream signal on every branch so exhaustion can still surface it.
  const signal = { attempts, statusCode: httpStatus, code, retryAfter: null };

  if (hasFlushed(res)) return { ...signal, retry: false, reason: 'response_already_flushed', exhausted: false };
  if (error) {
    const retry = isTransportRetryable(code);
    return {
      ...signal,
      retry,
      reason: exhausted ? 'attempts_exhausted' : (retry ? 'transport_never_dialed' : 'transport_indeterminate'),
      exhausted
    };
  }
  if (httpStatus !== null) {
    const retry = isRetryableStatus(httpStatus);
    return {
      ...signal,
      retry,
      reason: retry ? (exhausted ? 'attempts_exhausted' : 'upstream_unavailable_status') : 'upstream_client_error',
      retryAfter: retry && !exhausted ? (retryAfter || null) : null,
      exhausted
    };
  }
  return { ...signal, retry: false, reason: 'no_retryable_signal', exhausted: false };
}

/**
 * Structured error forwarded to the client when retries are exhausted or
 * ineligible. Always carries attempts, the final upstream status (or transport
 * code) and the upstream message verbatim.
 */
function buildExhaustedError({
  attempts,
  maxAttempts,
  statusCode,
  code,
  upstreamMessage,
  decision
}: {
  attempts: number;
  maxAttempts?: number;
  statusCode?: number | null;
  code?: string | null;
  upstreamMessage?: string | null;
  decision?: { reason?: string; exhausted?: boolean } | null;
}): ExhaustedErrorEnvelope {
  const message = upstreamMessage || (code ? `Bridge transport error: ${code}` : 'Bridge forwarding failed');
  return {
    error: {
      message,
      type: 'upstream_error',
      attempts_made: attempts,
      max_attempts: maxAttempts || MAX_ATTEMPTS,
      final_status: Number.isInteger(statusCode) ? (statusCode as number) : null,
      final_transport_code: code || null,
      retry_exhausted: Boolean(decision && decision.exhausted),
      retry_suppressed_reason: decision && decision.reason ? decision.reason : null,
      upstream_message: message
    }
  };
}

function buildRequestOptions(
  url: string,
  headers: http.OutgoingHttpHeaders,
  agent?: http.Agent
): { secure: boolean; options: https.RequestOptions } {
  const parsed = new URL(url);
  const secure = parsed.protocol === 'https:';
  return {
    secure,
    options: {
      hostname: parsed.hostname,
      port: parsed.port || (secure ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'POST',
      headers,
      agent: agent || (secure ? undefined : httpAgent),
      ...(secure ? { ecdhCurve: getPreferredTlsEcdhCurve() } : {})
    }
  };
}

function createAttemptDispatcher(
  onProgress?: (status: Record<string, unknown>) => void,
  requestTimeoutMs: number = DEFAULT_REQUEST_TIMEOUT_MS
): DispatchAttemptFn {
  const _noop = (status: Record<string, unknown>): Record<string, unknown> => status;
  const report = typeof onProgress === 'function' ? onProgress : _noop;
  const timeoutMs = Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0
    ? requestTimeoutMs
    : DEFAULT_REQUEST_TIMEOUT_MS;

  return function dispatchAttempt(attemptNumber, url, headers, body, signal): Promise<DispatchAttemptOutcome> {
    if (signal?.aborted) {
      const abortErr = Object.assign(new Error('Request aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
      return Promise.resolve({ kind: 'error', attempt: attemptNumber, code: 'ABORT_ERR', error: abortErr });
    }
    const { secure, options } = buildRequestOptions(url, headers);
    const reqOptions = signal ? { ...options, signal } : options;
    const client = secure ? https : http;

    return new Promise((resolve) => {
      let settled = false;
      // Resolved once by whichever of response/error fires first.
      const settle = (value: DispatchAttemptOutcome): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      const req = client.request(reqOptions, (upstreamRes) => {
        report({ type: 'response', attemptNumber, statusCode: upstreamRes.statusCode });
        settle({
          kind: 'response',
          attempt: attemptNumber,
          statusCode: upstreamRes.statusCode,
          retryAfter: upstreamRes.headers['retry-after'],
          body: upstreamRes
        });
      });

      req.setTimeout(timeoutMs, () => {
        const timeoutErr = Object.assign(
          new Error(`Upstream request timed out after ${timeoutMs}ms`),
          { code: 'ETIMEDOUT' }
        );
        report({ type: 'transport_error', attemptNumber, code: 'ETIMEDOUT' });
        req.destroy(timeoutErr);
      });

      req.on('error', (err: Error & TransportErrorLike) => {
        const code = err.name === 'AbortError' ? 'ABORT_ERR' : (err.code || null);
        report({ type: 'transport_error', attemptNumber, code });
        settle({ kind: 'error', attempt: attemptNumber, code, error: err });
      });

      req.write(body);
      req.end();
    });
  };
}

/**
 * Read an upstream error body verbatim (bounded) for structured surfacing.
 */
function readUpstreamBody(stream: Readable, limit = 4000): Promise<string> {
  return new Promise((resolve) => {
    let raw = '';
    let settled = false;
    const onData = (chunk: Buffer | string): void => {
      if (settled || raw.length >= limit) return;
      raw += chunk.toString('utf8').slice(0, limit - raw.length);
    };
    const cleanup = (): void => {
      if (typeof stream.removeListener === 'function') {
        stream.removeListener('data', onData);
        stream.removeListener('end', finish);
        stream.removeListener('error', finish);
        stream.removeListener('aborted', finish);
        stream.removeListener('close', finish);
      }
    };
    const finish = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(raw);
    };
    stream.on('data', onData);
    stream.on('end', finish);
    stream.on('error', finish);
    stream.on('aborted', finish);
    stream.on('close', finish);
  });
}

function extractUpstreamMessage(rawBody: unknown): string | null {
  const text = String(rawBody || '').trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as { error?: string | { message?: string }; message?: string };
    const candidate = parsed && parsed.error;
    if (typeof candidate === 'string') return candidate;
    if (candidate && typeof candidate.message === 'string') return candidate.message;
    if (parsed && typeof parsed.message === 'string') return parsed.message;
  } catch { /* non-JSON error bodies are surfaced verbatim below */ }
  return text;
}

/**
 * Forward a chat/completions POST with same-provider, pre-first-byte retries.
 *
 * The SAME url, headers, body and model are re-sent on every attempt. Once
 * `res` has flushed, retries stop immediately.
 */
async function forwardWithRetry(options: ForwardWithRetryOptions): Promise<ForwardWithRetryResult> {
  const {
    url,
    headers,
    body,
    res,
    signal,
    onRetry,
    random,
    sleep,
    dispatch = createAttemptDispatcher(undefined, options.timeoutMs)
  } = options;
  const attemptsAllowed = Math.min(options.maxAttempts || MAX_ATTEMPTS, MAX_ATTEMPTS);
  const budgetMs = options.maxRetryBudgetMs || DEFAULT_MAX_RETRY_BUDGET_MS;
  const now = options.now || Date.now;
  const startedAt = now();
  const retried: RetryRecord[] = [];
  const waitMs = sleep || ((ms: number) => defaultSleep(ms, signal));

  for (let attempt = 1; attempt <= attemptsAllowed; attempt += 1) {
    if (signal?.aborted) return suppressed(retried, attempt - 1, 'client_aborted', attemptsAllowed);
    if (hasFlushed(res)) return suppressed(retried, attempt - 1, 'response_already_flushed', attemptsAllowed);

    const outcome = await dispatch(attempt, url, headers, body, signal);
    if (signal?.aborted) {
      if (outcome.kind === 'response' && outcome.body && typeof outcome.body.destroy === 'function') {
        outcome.body.destroy();
      }
      return suppressed(retried, attempt, 'client_aborted', attemptsAllowed);
    }

    if (outcome.kind === 'response' && outcome.statusCode !== undefined && outcome.statusCode < 400) {
      return { delivered: true, attempts: attempt, retried, response: outcome };
    }

    let upstreamMessage: string | null = null;
    if (outcome.kind === 'response') {
      upstreamMessage = extractUpstreamMessage(await readUpstreamBody(outcome.body));
      if (outcome.body && typeof outcome.body.destroy === 'function') {
        outcome.body.destroy();
      }
    }
    if (signal?.aborted) return suppressed(retried, attempt, 'client_aborted', attemptsAllowed);

    const decision = classifyRetryDecision({
      attempt,
      maxAttempts: attemptsAllowed,
      res,
      error: outcome.kind === 'error' ? outcome.error : null,
      statusCode: outcome.kind === 'response' ? outcome.statusCode : undefined,
      retryAfter: outcome.kind === 'response' ? outcome.retryAfter : null
    });
    decision.upstreamMessage = upstreamMessage;

    if (!decision.retry || decision.exhausted) return failed(decision, retried, decision.reason, attemptsAllowed);

    const { delayMs, source } = computeRetryDelay(attempt, decision.retryAfter, random);
    if (now() - startedAt + delayMs > budgetMs) {
      return failed(decision, retried, 'retry_budget_exceeded', attemptsAllowed);
    }

    retried.push({
      attempt,
      reason: decision.reason,
      delay_ms: delayMs,
      delay_source: source,
      status: decision.statusCode || null,
      code: decision.code || null
    });
    if (typeof onRetry === 'function') onRetry({ attempt, delayMs, source, decision });
    await waitMs(delayMs);
    if (signal?.aborted) return suppressed(retried, attempt, 'client_aborted', attemptsAllowed);
  }

  return suppressed(retried, attemptsAllowed, 'attempts_exhausted', attemptsAllowed);
}

function defaultSleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function failed(
  decision: RetryDecision,
  retried: RetryRecord[],
  suppressedReason: string,
  maxAttempts?: number
): ForwardWithRetryResult {
  return {
    delivered: false,
    attempts: decision.attempts,
    retried,
    error: {
      ...buildExhaustedError({
        attempts: decision.attempts,
        maxAttempts,
        statusCode: decision.statusCode,
        code: decision.code,
        upstreamMessage: decision.upstreamMessage,
        decision
      }),
      retry_suppressed_reason: suppressedReason
    }
  };
}

function suppressed(
  retried: RetryRecord[],
  attempts: number,
  suppressedReason: string,
  maxAttempts?: number
): ForwardWithRetryResult {
  return {
    delivered: false,
    attempts,
    retried,
    error: {
      ...buildExhaustedError({
        attempts,
        maxAttempts,
        decision: { reason: suppressedReason, exhausted: false }
      }),
      retry_suppressed_reason: suppressedReason
    }
  };
}

export {
  MAX_ATTEMPTS,
  BASE_BACKOFF_MS,
  MAX_BACKOFF_MS,
  DEFAULT_MAX_RETRY_BUDGET_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  RETRYABLE_TRANSPORT_CODES,
  RETRYABLE_HTTP_STATUSES,
  INDETERMINATE_TRANSPORT_CODES,
  retryBudgets,
  capabilityReport,
  isTransportRetryable,
  isRetryableStatus,
  hasFlushed,
  computeBackoffDelay,
  computeRetryDelay,
  parseRetryAfterHeader,
  classifyRetryDecision,
  buildExhaustedError,
  readUpstreamBody,
  extractUpstreamMessage,
  forwardWithRetry
};
