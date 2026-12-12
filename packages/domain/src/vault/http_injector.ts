/**
 * Safe built-in Node `fetch` HTTP injector for `token`, `api_key`, and
 * `username_password` credentials with SSRF, DNS-rebinding, and redirect-hop guards.
 */

'use strict';

import type {
  VaultApiKeyPayload,
  VaultCredentialMeta,
  VaultRunRequest,
  VaultTokenPayload,
  VaultUsernamePasswordPayload
} from '@konoha/contracts';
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
  'x-api-key'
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

async function readCappedBody(res: Response): Promise<string> {
  const rawBuf = Buffer.from(await res.arrayBuffer());
  if (rawBuf.length <= MAX_HTTP_BODY_BYTES) {
    return rawBuf.toString('utf8');
  }
  return `${rawBuf.subarray(0, MAX_HTTP_BODY_BYTES).toString('utf8')}\n[TRUNCATED at ${MAX_HTTP_BODY_BYTES} bytes]`;
}

function formatSafeResponseHeaders(headers: Headers): string {
  const lines: string[] = [];
  headers.forEach((value, key) => {
    if (REDACTED_RESPONSE_HEADERS.has(key.toLowerCase())) return;
    lines.push(`${key}: ${value}`);
  });
  return lines.join('\n');
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Execute an authenticated HTTP(S) request with SSRF/DNS validation on the
 * initial URL and every redirect hop, response body capping, and timeout enforcement.
 */
export async function executeHttpVaultRequest(
  meta: VaultCredentialMeta,
  payload: VaultTokenPayload | VaultApiKeyPayload | VaultUsernamePasswordPayload,
  request: VaultRunRequest,
  options: HttpInjectorOptions
): Promise<InjectorExecResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const method = (request.httpMethod || 'GET').trim().toUpperCase();
  if (!ALLOWED_HTTP_METHODS.has(method)) {
    throw new Error(`VAULT_INVALID_HTTP_METHOD: Unsupported HTTP method "${method}".`);
  }
  const authHeader = buildInjectedAuthHeader(meta, payload);
  let currentUrl = resolveInitialHttpUrl(meta, payload, request);
  const headers = buildRequestHeaders(request.httpHeaders, authHeader);
  let initialOrigin = '';

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const validated = await validateHttpTargetUrl(currentUrl, meta.allowedHosts, options.dnsLookup);
    if (!validated.ok) {
      throw new Error(`${validated.code}: ${validated.reason}`);
    }
    if (!initialOrigin) {
      initialOrigin = validated.url.origin;
    } else if (validated.url.origin !== initialOrigin) {
      stripSensitiveHeadersOnCrossOrigin(headers, authHeader.name);
    }

    const res = await fetchImpl(validated.url.toString(), {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : request.httpBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs)
    });

    if (isRedirectStatus(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) {
        return { exitCode: 1, stdout: `HTTP ${res.status}`, stderr: 'Redirect missing Location header.' };
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error(`VAULT_SSRF_REDIRECT_LIMIT: Exceeded max redirect hops (${MAX_REDIRECT_HOPS}).`);
      }
      currentUrl = new URL(loc, validated.url).toString();
      continue;
    }

    const safeHdrs = formatSafeResponseHeaders(res.headers);
    const body = await readCappedBody(res);
    const stdout = [
      `HTTP ${res.status} ${res.statusText || ''}`.trim(),
      safeHdrs,
      '',
      body
    ].join('\n');
    return {
      exitCode: res.ok ? 0 : 1,
      stdout,
      stderr: res.ok ? '' : `HTTP request returned status ${res.status}`
    };
  }

  throw new Error('VAULT_SSRF_REDIRECT_LIMIT: Exceeded redirect limit.');
}
