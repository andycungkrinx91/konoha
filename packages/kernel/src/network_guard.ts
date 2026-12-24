/**
 * Shared SSRF defense, canonical IPv4/IPv6 classification, DNS pinning lookup,
 * and size-bounded HTTP fetch utilities.
 */

import * as dns from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import { getPreferredTlsEcdhCurve } from './tls_post_quantum.js';

export const MAX_HTTP_RESPONSE_BYTES = 2 * 1024 * 1024;
export const MAX_SSRF_REDIRECT_HOPS = 3;

export type IpClassification = 'public' | 'blocked_metadata_or_unspec' | 'private_or_loopback';

export type SafeUrlValidation =
  | { ok: true; parsed: URL }
  | { ok: false; reason: string };

export interface ValidateUrlOptions {
  allowPrivate?: boolean;
  errorPrefix?: string;
  blockLocalHostnames?: boolean;
}

function normalizeHostname(rawHost: string): string {
  return String(rawHost || '')
    .trim()
    .replace(/^\[(.*)\]$/, '$1')
    .split('%')[0]
    .replace(/\.+$/, '')
    .toLowerCase();
}

function parseIpv4Number(ip: string): number | null {
  if (!net.isIPv4(ip)) return null;
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function _expandIpv6Words(rawIp: string): number[] | null {
  let clean = normalizeHostname(rawIp);
  if (!clean.includes(':')) return null;

  const lastColon = clean.lastIndexOf(':');
  const tail = clean.slice(lastColon + 1);
  if (tail.includes('.')) {
    const ipv4 = parseIpv4Number(tail);
    if (ipv4 === null) return null;
    const hi = ((ipv4 >>> 16) & 0xffff).toString(16);
    const lo = (ipv4 & 0xffff).toString(16);
    clean = `${clean.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = clean.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const totalProvided = left.length + right.length;
  if (halves.length === 1 && totalProvided !== 8) return null;
  if (halves.length === 2 && totalProvided > 7) return null;

  const zerosNeeded = halves.length === 2 ? 8 - totalProvided : 0;
  const zeroGroups = Array.from({ length: zerosNeeded }, () => '0');
  const groups = [...left, ...zeroGroups, ...right];
  if (groups.length !== 8) return null;

  const words: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    words.push(parseInt(g, 16));
  }
  return words;
}

function _embeddedIpv4FromWords(w: number[]): string | null {
  const isZero6 = w[0] === 0 && w[1] === 0 && w[2] === 0 && w[3] === 0 && w[4] === 0;
  if (isZero6 && w[5] === 0xffff) {
    return `${(w[6] >>> 8) & 0xff}.${w[6] & 0xff}.${(w[7] >>> 8) & 0xff}.${w[7] & 0xff}`;
  }
  if (isZero6 && w[5] === 0 && !(w[6] === 0 && (w[7] === 0 || w[7] === 1))) {
    return `${(w[6] >>> 8) & 0xff}.${w[6] & 0xff}.${(w[7] >>> 8) & 0xff}.${w[7] & 0xff}`;
  }
  if (w[0] === 0x0064 && w[1] === 0xff9b && w[2] === 0 && w[3] === 0 && w[4] === 0 && w[5] === 0) {
    return `${(w[6] >>> 8) & 0xff}.${w[6] & 0xff}.${(w[7] >>> 8) & 0xff}.${w[7] & 0xff}`;
  }
  if (w[0] === 0x2002) {
    return `${(w[1] >>> 8) & 0xff}.${w[1] & 0xff}.${(w[2] >>> 8) & 0xff}.${w[2] & 0xff}`;
  }
  return null;
}

function classifyIpv4(ip: string): IpClassification {
  const n = parseIpv4Number(ip);
  if (n === null) return 'public';
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;
  if (a === 169 && b === 254) return 'blocked_metadata_or_unspec';
  if (n === 0x646464c8) return 'blocked_metadata_or_unspec'; // 100.100.100.200
  if (a === 0) return 'blocked_metadata_or_unspec'; // 0.0.0.0/8
  if (a >= 224) return 'blocked_metadata_or_unspec'; // multicast + reserved
  if (a === 127) return 'private_or_loopback';
  if (a === 10) return 'private_or_loopback';
  if (a === 172 && b >= 16 && b <= 31) return 'private_or_loopback';
  if (a === 192 && b === 168) return 'private_or_loopback';
  if (a === 100 && b >= 64 && b <= 127) return 'private_or_loopback'; // CGNAT 100.64/10
  if (a === 192 && b === 0 && ((n >>> 8) & 0xff) === 0) return 'private_or_loopback';
  if (a === 198 && (b === 18 || b === 19)) return 'private_or_loopback';
  return 'public';
}

function classifyIpAddress(rawIp: string): IpClassification {
  const clean = normalizeHostname(rawIp);
  if (net.isIPv4(clean)) return classifyIpv4(clean);
  const words = _expandIpv6Words(clean);
  if (!words) return 'public';

  const embedded = _embeddedIpv4FromWords(words);
  if (embedded) return classifyIpv4(embedded);

  const allZeroExceptLast = words.slice(0, 7).every((x) => x === 0);
  if (allZeroExceptLast && words[7] === 0) return 'blocked_metadata_or_unspec'; // ::
  if (allZeroExceptLast && words[7] === 1) return 'private_or_loopback'; // ::1
  if ((words[0] & 0xffc0) === 0xfe80) return 'blocked_metadata_or_unspec'; // fe80::/10 link-local
  if ((words[0] & 0xff00) === 0xfd00) return 'blocked_metadata_or_unspec'; // fd00::/8 (incl AWS fd00:ec2::254)
  if ((words[0] & 0xfe00) === 0xfc00) return 'private_or_loopback'; // fc00::/7 ULA
  if ((words[0] & 0xff00) === 0xff00) return 'blocked_metadata_or_unspec'; // ff00::/8 multicast
  return 'public';
}

function isLoopbackHost(rawHost: string): boolean {
  const host = normalizeHostname(rawHost);
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host === '127.0.0.1' || host === '::1') return true;
  const words = _expandIpv6Words(host);
  if (words) {
    const embedded = _embeddedIpv4FromWords(words);
    if (embedded) return classifyIpv4(embedded) === 'private_or_loopback' && embedded.startsWith('127.');
    return words.slice(0, 7).every((x) => x === 0) && words[7] === 1;
  }
  return net.isIPv4(host) && (parseIpv4Number(host)! >>> 24) === 127;
}

function _checkHostSafety(
  hostname: string,
  allowPrivate: boolean,
  prefix: string,
  blockLocalHostnames: boolean
): string | null {
  if (!hostname) return `${prefix}Missing target hostname`;
  if (
    hostname === 'metadata.google.internal' ||
    hostname.startsWith('metadata.') ||
    hostname === 'instance-data'
  ) {
    return `${prefix}Target host "${hostname}" blocked by SSRF protection policy`;
  }

  const ipClass = classifyIpAddress(hostname);
  if (ipClass === 'blocked_metadata_or_unspec') {
    return `${prefix}Target host "${hostname}" blocked by SSRF protection policy`;
  }
  if (!allowPrivate) {
    const isPrivateHostname =
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      (blockLocalHostnames && (hostname.endsWith('.local') || hostname.endsWith('.internal')));
    if (isPrivateHostname || ipClass === 'private_or_loopback') {
      return `${prefix}Target host "${hostname}" is a loopback or private address; set KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS=1 to permit local targets`;
    }
  }
  return null;
}

function validateSafeHttpUrl(urlString: unknown, options: ValidateUrlOptions = {}): SafeUrlValidation {
  const prefix = options.errorPrefix ?? '';
  const allowPrivate = Boolean(options.allowPrivate);
  const blockLocalHostnames = options.blockLocalHostnames !== false;

  if (typeof urlString !== 'string' || !urlString.trim()) {
    return { ok: false, reason: `${prefix}Empty or missing target URL` };
  }
  let parsed: URL;
  try {
    parsed = new URL(urlString.trim());
  } catch (err) {
    return { ok: false, reason: `${prefix}Malformed URL: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `${prefix}Disallowed protocol scheme "${parsed.protocol}"` };
  }
  const hostname = normalizeHostname(parsed.hostname);
  const hostFailure = _checkHostSafety(hostname, allowPrivate, prefix, blockLocalHostnames);
  if (hostFailure) {
    return { ok: false, reason: hostFailure };
  }
  const port = parsed.port ? parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
  if (Number.isNaN(port) || port < 80 || (port > 80 && port < 1024 && port !== 443)) {
    return { ok: false, reason: `${prefix}Target port ${port} is a restricted system port` };
  }
  return { ok: true, parsed };
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | dns.LookupAddress[],
  family?: number
) => void;

function createSsrfSafeLookup(options: {
  allowPrivate?: boolean;
  errorPrefix?: string;
  lookupFn?: typeof dns.lookup;
} = {}): (hostname: string, opts: dns.LookupOptions | number, cb: LookupCallback) => void {
  const allowPrivate = Boolean(options.allowPrivate);
  const prefix = options.errorPrefix ?? '';
  const resolveFn = options.lookupFn || dns.lookup;

  return (hostname: string, opts: dns.LookupOptions | number, cb: LookupCallback): void => {
    const cleanHost = normalizeHostname(hostname);
    const wantsAll = typeof opts === 'object' && opts !== null && Boolean(opts.all);
    const directFamily = net.isIP(cleanHost);

    if (directFamily) {
      const ipClass = classifyIpAddress(cleanHost);
      if (ipClass === 'blocked_metadata_or_unspec' || (!allowPrivate && ipClass === 'private_or_loopback')) {
        cb(new Error(`${prefix}Resolved host "${cleanHost}" blocked by SSRF protection policy`), '');
        return;
      }
      if (wantsAll) {
        cb(null, [{ address: cleanHost, family: directFamily }]);
      } else {
        cb(null, cleanHost, directFamily);
      }
      return;
    }

    resolveFn(cleanHost, { all: true }, (err, records) => {
      if (err) {
        cb(err, '');
        return;
      }
      const list = Array.isArray(records) ? records : [];
      if (list.length === 0) {
        cb(new Error(`${prefix}DNS resolution returned no addresses for "${cleanHost}"`), '');
        return;
      }
      for (const rec of list) {
        const ipClass = classifyIpAddress(rec.address);
        if (ipClass === 'blocked_metadata_or_unspec' || (!allowPrivate && ipClass === 'private_or_loopback')) {
          cb(new Error(`${prefix}Resolved host "${cleanHost}" IP "${rec.address}" blocked by SSRF protection policy`), '');
          return;
        }
      }
      if (wantsAll) {
        cb(null, list);
      } else {
        cb(null, list[0].address, list[0].family);
      }
    });
  };
}

interface HttpSafeFetchResult {
  status: number;
  finalUrl: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function _singleSafeRequest(
  targetUrl: string,
  opts: {
    allowPrivate: boolean;
    maxBytes: number;
    timeoutMs: number;
    headers: Record<string, string>;
    lookupFn?: typeof dns.lookup;
  }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const check = validateSafeHttpUrl(targetUrl, { allowPrivate: opts.allowPrivate });
  if (!check.ok) {
    return Promise.reject(new Error(check.reason));
  }
  const urlObj = check.parsed;
  const isHttps = urlObj.protocol === 'https:';
  const transport = isHttps ? https : http;
  const safeLookup = createSsrfSafeLookup({
    allowPrivate: opts.allowPrivate,
    lookupFn: opts.lookupFn
  });

  return new Promise((resolve, reject) => {
    let settled = false;
    const finishErr = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const reqOpts: https.RequestOptions = {
      hostname: normalizeHostname(urlObj.hostname),
      port: urlObj.port || (isHttps ? 443 : 80),
      path: `${urlObj.pathname || '/'}${urlObj.search || ''}`,
      method: 'GET',
      headers: opts.headers,
      timeout: opts.timeoutMs,
      lookup: safeLookup as http.RequestOptions['lookup'],
      ...(isHttps ? { ecdhCurve: getPreferredTlsEcdhCurve() } : {})
    };
    const req = transport.request(reqOpts, (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          if (!settled) {
            settled = true;
            resolve({ status, headers: res.headers, body: '' });
          }
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        let ended = false;
        res.on('data', (chunk: Buffer | string) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > opts.maxBytes) {
            res.destroy();
            finishErr(new Error(`Response body exceeds ${opts.maxBytes} bytes limit`));
            return;
          }
          chunks.push(buf);
        });
        res.on('error', (err: Error) => finishErr(err));
        res.on('aborted', () => finishErr(new Error('Upstream response aborted')));
        res.on('end', () => {
          ended = true;
          if (settled) return;
          settled = true;
          resolve({ status, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('close', () => {
          if (!ended && !settled) finishErr(new Error('Upstream response closed before end'));
        });
      }
    );

    req.on('timeout', () => {
      req.destroy();
      finishErr(new Error(`Request timed out after ${opts.timeoutMs}ms`));
    });
    req.on('error', (err: Error) => finishErr(err));
    req.end();
  });
}

async function httpGetWithSsrfProtection(
  urlString: string,
  options: {
    allowPrivate?: boolean;
    maxBytes?: number;
    timeoutMs?: number;
    maxRedirects?: number;
    headers?: Record<string, string>;
    lookupFn?: typeof dns.lookup;
  } = {}
): Promise<HttpSafeFetchResult> {
  const allowPrivate = Boolean(options.allowPrivate);
  const maxBytes = options.maxBytes || MAX_HTTP_RESPONSE_BYTES;
  const timeoutMs = options.timeoutMs || 10000;
  const maxRedirects = options.maxRedirects ?? MAX_SSRF_REDIRECT_HOPS;
  const headers = options.headers || {};

  let currentUrl = urlString;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const res = await _singleSafeRequest(currentUrl, {
      allowPrivate,
      maxBytes,
      timeoutMs,
      headers,
      lookupFn: options.lookupFn
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.location;
      if (!location || typeof location !== 'string') {
        throw new Error(`HTTP ${res.status} redirect missing Location header`);
      }
      if (hop >= maxRedirects) {
        throw new Error(`Exceeded maximum redirects (${maxRedirects})`);
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    return { status: res.status, finalUrl: currentUrl, headers: res.headers, body: res.body };
  }
  throw new Error(`Exceeded maximum redirects (${maxRedirects})`);
}

export {
  normalizeHostname,
  classifyIpAddress,
  isLoopbackHost,
  validateSafeHttpUrl,
  createSsrfSafeLookup,
  httpGetWithSsrfProtection
};
