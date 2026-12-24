/**
 * Safe built-in Node `fetch` HTTP injector for `token`, `api_key`, and
 * `username_password` credentials with SSRF, DNS-rebinding, and redirect-hop guards.
 */

'use strict';

import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import type {
  VaultApiKeyPayload,
  VaultCredentialMeta,
  VaultRunRequest,
  VaultTokenPayload,
  VaultUsernamePasswordPayload
} from '@konoha/contracts';
import { getPreferredTlsEcdhCurve, swallow } from '@konoha/kernel';
import { validateHttpTargetUrl } from './ssrf.js';
import type { DnsLookupFn } from './ssrf.js';

export type VaultFetchImpl = typeof fetch;

export interface HttpInjectorOptions {
  timeoutMs: number;
  fetchImpl?: VaultFetchImpl;
  dnsLookup?: DnsLookupFn;
}

export interface InjectorExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const MAX_HTTP_BODY_BYTES = 1024 * 1024;
const MAX_REDIRECT_HOPS = 3;
const ALLOWED_HTTP_METHODS = new Set<string>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
const SAFE_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const CTL_OR_CRLF_RE = /[\r\n\0]/;

const BLOCKED_AGENT_HEADERS = new Set<string>([
  'authorization',
  'proxy-authorization',
  'cookie',
  'x-api-key',
  'host'
]);

const REDACTED_RESPONSE_HEADERS = new Set<string>([
  'authorization',
  'set-cookie',
  'www-authenticate',
  'proxy-authenticate'
]);

function resolveInitialHttpUrl(
  meta: VaultCredentialMeta,
  payload: VaultTokenPayload | VaultApiKeyPayload | VaultUsernamePasswordPayload,
  request: VaultRunRequest
): string {
  const base = (request.targetHost || '').trim()
    || (meta.kind === 'api_key' ? ((payload as VaultApiKeyPayload).baseUrl || '').trim() : '')
    || (meta.metadata.baseUrl || '').trim();
  if (!base) {
    throw new Error('VAULT_TARGET_HOST_REQUIRED: HTTP request requires targetHost or credential baseUrl.');
  }
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(base);
  const fullBase = hasScheme ? base : `https://${base}`;
  if (!request.httpPath) return fullBase;
  const rawPath = request.httpPath;
  if (CTL_OR_CRLF_RE.test(rawPath)) {
    throw new Error('VAULT_INVALID_HTTP_PATH: HTTP path must not contain CR, LF, or NUL bytes.');
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawPath) || rawPath.trim().startsWith('//')) {
    throw new Error('VAULT_INVALID_HTTP_PATH: HTTP path must be relative to the validated target origin.');
  }
  const baseUrl = new URL(fullBase);
  const resolved = new URL(rawPath, baseUrl);
  if (resolved.origin !== baseUrl.origin) {
    throw new Error('VAULT_INVALID_HTTP_PATH: HTTP path cannot change the validated target origin.');
  }
  return resolved.toString();
}

function buildInjectedAuthHeader(
  meta: VaultCredentialMeta,
  payload: VaultTokenPayload | VaultApiKeyPayload | VaultUsernamePasswordPayload
): { name: string; value: string } {
  if (meta.kind === 'token') {
    const tok = (payload as VaultTokenPayload).token;
    return { name: 'Authorization', value: `Bearer ${tok}` };
  }
  if (meta.kind === 'api_key') {
    const ak = payload as VaultApiKeyPayload;
    const headerName = (ak.headerName || 'Authorization').trim() || 'Authorization';
    const prefix = ak.prefix !== undefined ? ak.prefix.trim() : (headerName.toLowerCase() === 'authorization' ? 'Bearer' : '');
    const value = prefix ? `${prefix} ${ak.apiKey}` : ak.apiKey;
    return { name: headerName, value };
  }
  const up = payload as VaultUsernamePasswordPayload;
  const encoded = Buffer.from(`${up.username}:${up.password}`, 'utf8').toString('base64');
  return { name: 'Authorization', value: `Basic ${encoded}` };
}

function buildRequestHeaders(
  agentHeaders: Record<string, string> | undefined,
  authHeader: { name: string; value: string }
): Record<string, string> {
  const headers: Record<string, string> = {};
  const authLower = authHeader.name.toLowerCase();
  if (agentHeaders && typeof agentHeaders === 'object') {
    for (const [k, v] of Object.entries(agentHeaders)) {
      const trimmedKey = k.trim();
      const lk = trimmedKey.toLowerCase();
      if (!lk || typeof v !== 'string') continue;
      if (!SAFE_HEADER_NAME_RE.test(trimmedKey) || CTL_OR_CRLF_RE.test(v)) {
        throw new Error(`VAULT_INVALID_HTTP_HEADER: Invalid header name or CRLF injection blocked for "${trimmedKey}".`);
      }
      if (BLOCKED_AGENT_HEADERS.has(lk) || lk === authLower) continue;
      headers[trimmedKey] = v;
    }
  }
  headers[authHeader.name] = authHeader.value;
  return headers;
}

function stripSensitiveHeadersOnCrossOrigin(headers: Record<string, string>, authHeaderName: string): void {
  const authLower = authHeaderName.toLowerCase();
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (lower === authLower || BLOCKED_AGENT_HEADERS.has(lower)) {
      delete headers[key];
    }
  }
}

function stripBodyHeaders(headers: Record<string, string>): void {
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (lower === 'content-type' || lower === 'content-length' || lower === 'transfer-encoding') {
      delete headers[key];
    }
  }
}

async function cancelBodySafely(
  body: { cancel: () => Promise<unknown> } | null | undefined,
  site: string
): Promise<void> {
  if (!body) return;
  try {
    await body.cancel();
  } catch (err) {
    swallow(err, site);
  }
}

async function readCappedFetchBody(res: Response): Promise<string> {
  if (!res.body) {
    const rawBuf = Buffer.from(await res.arrayBuffer());
    if (rawBuf.length <= MAX_HTTP_BODY_BYTES) return rawBuf.toString('utf8');
    return `${rawBuf.subarray(0, MAX_HTTP_BODY_BYTES).toString('utf8')}\n[TRUNCATED at ${MAX_HTTP_BODY_BYTES} bytes]`;
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      const remaining = MAX_HTTP_BODY_BYTES - totalBytes;
      if (chunk.length > remaining) {
        if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
        totalBytes = MAX_HTTP_BODY_BYTES;
        truncated = true;
        await cancelBodySafely(reader, 'http_injector#cancelTruncatedBody');
        break;
      }
      chunks.push(chunk);
      totalBytes += chunk.length;
    }
  } finally {
    reader.releaseLock();
  }
  const text = Buffer.concat(chunks, totalBytes).toString('utf8');
  return truncated ? `${text}\n[TRUNCATED at ${MAX_HTTP_BODY_BYTES} bytes]` : text;
}

function formatSafeResponseHeaders(headers: Headers): string {
  const lines: string[] = [];
  headers.forEach((value, key) => {
    if (REDACTED_RESPONSE_HEADERS.has(key.toLowerCase())) return;
    lines.push(`${key}: ${value}`);
  });
  return lines.join('\n');
}

function formatSafeNodeHeaders(headers: http.IncomingHttpHeaders): string {
  const lines: string[] = [];
  for (const [key, val] of Object.entries(headers)) {
    if (val === undefined || REDACTED_RESPONSE_HEADERS.has(key.toLowerCase())) continue;
    lines.push(`${key}: ${Array.isArray(val) ? val.join(', ') : val}`);
  }
  return lines.join('\n');
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

interface SingleHopResponse {
  status: number;
  statusText: string;
  ok: boolean;
  location: string | null;
  safeHeaders: string;
  body: string;
}

function executePinnedNodeRequest(
  targetUrl: URL,
  resolvedAddresses: readonly string[],
  method: string,
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs: number
): Promise<SingleHopResponse> {
  const pinnedIp = (resolvedAddresses[0] || '').replace(/^\[|\]$/g, '');
  if (!pinnedIp) {
    throw new Error('VAULT_DNS_RESOLUTION_FAILED: Missing resolved IP address for pinned connection.');
  }
  const pinnedFamily = net.isIPv6(pinnedIp) ? 6 : 4;
  const mod = targetUrl.protocol === 'https:' ? https : http;
  const signal = AbortSignal.timeout(Math.max(1, timeoutMs));

  const lookup: net.LookupFunction = (_hostname, lookupOpts, cb) => {
    if (typeof lookupOpts === 'object' && lookupOpts !== null && lookupOpts.all) {
      cb(null, [{ address: pinnedIp, family: pinnedFamily }]);
      return;
    }
    cb(null, pinnedIp, pinnedFamily);
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishErr = (err: unknown): void => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const req = mod.request(
      targetUrl,
      {
        method,
        headers,
        lookup,
        agent: false,
        signal,
        ...(targetUrl.protocol === 'https:'
          ? {
              servername: targetUrl.hostname.replace(/^\[|\]$/g, ''),
              ecdhCurve: getPreferredTlsEcdhCurve()
            }
          : {})
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const statusText = res.statusMessage || '';
        const rawLoc = res.headers.location;
        const location = Array.isArray(rawLoc) ? (rawLoc[0] ?? null) : (rawLoc ?? null);
        if (isRedirectStatus(status)) {
          res.destroy();
          if (!settled) {
            settled = true;
            resolve({
              status,
              statusText,
              ok: false,
              location,
              safeHeaders: formatSafeNodeHeaders(res.headers),
              body: ''
            });
          }
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let truncated = false;
        const complete = (): void => {
          if (settled) return;
          settled = true;
          const text = Buffer.concat(chunks, totalBytes).toString('utf8');
          resolve({
            status,
            statusText,
            ok: status >= 200 && status < 300,
            location,
            safeHeaders: formatSafeNodeHeaders(res.headers),
            body: truncated ? `${text}\n[TRUNCATED at ${MAX_HTTP_BODY_BYTES} bytes]` : text
          });
        };

        res.on('data', (chunk: Buffer) => {
          if (truncated || settled) return;
          const remaining = MAX_HTTP_BODY_BYTES - totalBytes;
          if (chunk.length > remaining) {
            if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
            totalBytes = MAX_HTTP_BODY_BYTES;
            truncated = true;
            res.destroy();
            complete();
            return;
          }
          chunks.push(chunk);
          totalBytes += chunk.length;
        });
        res.on('end', complete);
        res.on('close', complete);
        res.on('error', (err) => {
          if (truncated) {
            complete();
            return;
          }
          finishErr(err);
        });
      }
    );

    req.on('error', finishErr);
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

/**
 * Execute an authenticated HTTP(S) request with SSRF/DNS validation and IP pinning
 * on the initial URL and every redirect hop, streaming response body cap, and shared deadline.
 */
export async function executeHttpVaultRequest(
  meta: VaultCredentialMeta,
  payload: VaultTokenPayload | VaultApiKeyPayload | VaultUsernamePasswordPayload,
  request: VaultRunRequest,
  options: HttpInjectorOptions
): Promise<InjectorExecResult> {
  const initialMethod = (request.httpMethod || 'GET').trim().toUpperCase();
  if (!ALLOWED_HTTP_METHODS.has(initialMethod)) {
    throw new Error(`VAULT_INVALID_HTTP_METHOD: Unsupported HTTP method "${initialMethod}".`);
  }
  const authHeader = buildInjectedAuthHeader(meta, payload);
  let currentUrl = resolveInitialHttpUrl(meta, payload, request);
  let currentMethod = initialMethod;
  let currentBody = currentMethod === 'GET' || currentMethod === 'HEAD' ? undefined : request.httpBody;
  const headers = buildRequestHeaders(request.httpHeaders, authHeader);
  let initialOrigin = '';
  const deadlineAt = Date.now() + Math.max(1, options.timeoutMs);

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      throw new Error(`VAULT_HTTP_TIMEOUT: HTTP request exceeded ${options.timeoutMs}ms shared deadline.`);
    }

    const validated = await validateHttpTargetUrl(currentUrl, meta.allowedHosts, options.dnsLookup);
    if (!validated.ok) {
      throw new Error(`${validated.code}: ${validated.reason}`);
    }
    if (!initialOrigin) {
      initialOrigin = validated.url.origin;
    } else if (validated.url.origin !== initialOrigin) {
      stripSensitiveHeadersOnCrossOrigin(headers, authHeader.name);
    }

    const hopRemainingMs = deadlineAt - Date.now();
    if (hopRemainingMs <= 0) {
      throw new Error(`VAULT_HTTP_TIMEOUT: HTTP request exceeded ${options.timeoutMs}ms shared deadline.`);
    }

    let hopRes: SingleHopResponse;
    if (options.fetchImpl) {
      const res = await options.fetchImpl(validated.url.toString(), {
        method: currentMethod,
        headers: { ...headers },
        body: currentMethod === 'GET' || currentMethod === 'HEAD' ? undefined : currentBody,
        redirect: 'manual',
        signal: AbortSignal.timeout(hopRemainingMs)
      });
      if (isRedirectStatus(res.status)) {
        await cancelBodySafely(res.body, 'http_injector#cancelRedirectBody');
        hopRes = {
          status: res.status,
          statusText: res.statusText || '',
          ok: false,
          location: res.headers.get('location'),
          safeHeaders: formatSafeResponseHeaders(res.headers),
          body: ''
        };
      } else {
        hopRes = {
          status: res.status,
          statusText: res.statusText || '',
          ok: res.ok,
          location: null,
          safeHeaders: formatSafeResponseHeaders(res.headers),
          body: await readCappedFetchBody(res)
        };
      }
    } else {
      hopRes = await executePinnedNodeRequest(
        validated.url,
        validated.resolvedAddresses,
        currentMethod,
        headers,
        currentMethod === 'GET' || currentMethod === 'HEAD' ? undefined : currentBody,
        hopRemainingMs
      );
    }

    if (isRedirectStatus(hopRes.status)) {
      const loc = hopRes.location;
      if (!loc) {
        return { exitCode: 1, stdout: `HTTP ${hopRes.status}`, stderr: 'Redirect missing Location header.' };
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error(`VAULT_SSRF_REDIRECT_LIMIT: Exceeded max redirect hops (${MAX_REDIRECT_HOPS}).`);
      }
      if (hopRes.status === 303 || ((hopRes.status === 301 || hopRes.status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET';
        currentBody = undefined;
        stripBodyHeaders(headers);
      }
      currentUrl = new URL(loc, validated.url).toString();
      continue;
    }

    const stdout = [
      `HTTP ${hopRes.status} ${hopRes.statusText}`.trim(),
      hopRes.safeHeaders,
      '',
      hopRes.body
    ].join('\n');
    return {
      exitCode: hopRes.ok ? 0 : 1,
      stdout,
      stderr: hopRes.ok ? '' : `HTTP request returned status ${hopRes.status}`
    };
  }

  throw new Error('VAULT_SSRF_REDIRECT_LIMIT: Exceeded redirect limit.');
}
