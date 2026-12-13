/**
 * Target host extraction, allowlist matching (exact, CIDR, wildcard domain),
 * and SSRF / DNS-rebinding protection for the Konoha Credentials Vault broker.
 */

'use strict';

import * as dns from 'node:dns/promises';
import * as net from 'node:net';

export interface DnsLookupEntry {
  address: string;
  family: number;
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true }
) => Promise<DnsLookupEntry[]>;

export type ResolvedIpClass = 'metadata' | 'loopback' | 'link_local' | 'private' | 'public';

export type HttpTargetValidationResult =
  | { ok: true; url: URL; hostname: string; resolvedAddresses: string[] }
  | { ok: false; code: string; reason: string };

const METADATA_HOSTNAMES = new Set<string>([
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'instance-data'
]);

const METADATA_IPS = new Set<string>([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'fd00:ec2::254'
]);

/** Convert strict canonical IPv4 dotted-quad into unsigned 32-bit int, or null. */
export function ipv4ToInt(ip: string): number | null {
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) return null;
  const parts = ip.split('.');
  let out = 0;
  for (const part of parts) {
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    out = (out * 256) + n;
  }
  return out >>> 0;
}

/** Check whether canonical IPv4 `ip` resides within `cidr` (e.g. `10.20.0.0/16`). */
export function matchesIpv4Cidr(ip: string, cidr: string): boolean {
  const slash = cidr.indexOf('/');
  if (slash === -1) return false;
  const baseIp = ipv4ToInt(cidr.slice(0, slash));
  const targetIp = ipv4ToInt(ip);
  const prefix = Number(cidr.slice(slash + 1));
  if (baseIp === null || targetIp === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    return false;
  }
  if (prefix === 0) return true;
  const mask = (~0 << (32 - prefix)) >>> 0;
  return ((baseIp & mask) >>> 0) === ((targetIp & mask) >>> 0);
}

/** Extract normalized hostname or IP from bare host, `user@host:port`, `[ipv6]:port`, or URL. */
export function extractTargetHost(rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
    } catch {
      return '';
    }
  }
  let candidate = trimmed;
  const atIdx = candidate.lastIndexOf('@');
  if (atIdx !== -1) {
    candidate = candidate.slice(atIdx + 1);
  }
  const slashIdx = candidate.indexOf('/');
  if (slashIdx !== -1) {
    candidate = candidate.slice(0, slashIdx);
  }
  if (candidate.startsWith('[')) {
    const close = candidate.indexOf(']');
    if (close !== -1) {
      return candidate.slice(1, close).toLowerCase();
    }
  }
  const colonIdx = candidate.indexOf(':');
  if (colonIdx !== -1 && candidate.indexOf(':', colonIdx + 1) === -1) {
    candidate = candidate.slice(0, colonIdx);
  }
  return candidate.replace(/\.+$/, '').toLowerCase();
}

/** Match normalized host against exact host/IP, IPv4 CIDR, `*`, or wildcard domain `*.example.com`. */
export function hostMatchesPattern(host: string, pattern: string): boolean {
  const h = host.trim().replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  const p = pattern.trim().replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!h || !p) return false;
  if (p === '*') return true;
  if (h === p) return true;
  if (p.includes('/')) {
    return matchesIpv4Cidr(h, p);
  }
  if (p.startsWith('*.')) {
    const suffix = p.slice(1);
    return h.endsWith(suffix) && h.length > suffix.length;
  }
  return false;
}

export function isHostAllowed(host: string, allowedHosts: readonly string[]): boolean {
  return allowedHosts.some((pattern) => hostMatchesPattern(host, pattern));
}

function expandIpv6Words(raw: string): number[] | null {
  const ip = raw.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (!ip || !ip.includes(':')) return null;
  let normalized = ip;
  const lastColon = normalized.lastIndexOf(':');
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4Int = ipv4ToInt(tail);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;
  const words: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    words.push(parseInt(g, 16));
  }
  return words;
}

function wordsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function unwrapEmbeddedIpv4(words: readonly number[]): string | null {
  const allZeroPrefix = words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0;
  if (allZeroPrefix && words[4] === 0 && words[5] === 0xffff) {
    return wordsToIpv4(words[6], words[7]);
  }
  if (allZeroPrefix && words[4] === 0xffff && words[5] === 0) {
    return wordsToIpv4(words[6], words[7]);
  }
  if (words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0) {
    return wordsToIpv4(words[6], words[7]);
  }
  if (allZeroPrefix && words[4] === 0 && words[5] === 0 && (words[6] !== 0 || words[7] > 1)) {
    return wordsToIpv4(words[6], words[7]);
  }
  if (words[0] === 0x2002) {
    return wordsToIpv4(words[1], words[2]);
  }
  return null;
}

function classifyIpv4(ip: string): ResolvedIpClass {
  if (METADATA_IPS.has(ip)) return 'metadata';
  if (matchesIpv4Cidr(ip, '127.0.0.0/8') || matchesIpv4Cidr(ip, '0.0.0.0/8')) return 'loopback';
  if (matchesIpv4Cidr(ip, '169.254.0.0/16')) return 'link_local';
  if (
    matchesIpv4Cidr(ip, '10.0.0.0/8') ||
    matchesIpv4Cidr(ip, '172.16.0.0/12') ||
    matchesIpv4Cidr(ip, '192.168.0.0/16') ||
    matchesIpv4Cidr(ip, '100.64.0.0/10') ||
    matchesIpv4Cidr(ip, '224.0.0.0/4') ||
    matchesIpv4Cidr(ip, '240.0.0.0/4') ||
    matchesIpv4Cidr(ip, '198.18.0.0/15') ||
    matchesIpv4Cidr(ip, '192.0.0.0/24') ||
    matchesIpv4Cidr(ip, '192.0.2.0/24') ||
    matchesIpv4Cidr(ip, '198.51.100.0/24') ||
    matchesIpv4Cidr(ip, '203.0.113.0/24')
  ) {
    return 'private';
  }
  return 'public';
}

export function classifyResolvedIp(rawIp: string): ResolvedIpClass {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (METADATA_IPS.has(ip)) return 'metadata';
  if (net.isIPv4(ip)) return classifyIpv4(ip);
  const words = expandIpv6Words(ip);
  if (words) {
    if (
      words[0] === 0xfd00 && words[1] === 0x0ec2 &&
      words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0 && words[6] === 0 &&
      words[7] === 0x0254
    ) {
      return 'metadata';
    }
    const embeddedV4 = unwrapEmbeddedIpv4(words);
    if (embeddedV4) return classifyIpv4(embeddedV4);
    const isZeroOrLoopback = words.slice(0, 7).every((w) => w === 0) && (words[7] === 0 || words[7] === 1);
    if (isZeroOrLoopback) return 'loopback';
    if ((words[0] & 0xffc0) === 0xfe80 || (words[0] & 0xffc0) === 0xfec0) return 'link_local';
    if ((words[0] & 0xfe00) === 0xfc00 || (words[0] & 0xff00) === 0xff00) return 'private';
    if (words[0] === 0x2001 && words[1] === 0x0000) return 'private';
  }
  return 'public';
}

export function isCloudMetadataTarget(hostOrIp: string): boolean {
  const norm = hostOrIp.trim().replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (METADATA_HOSTNAMES.has(norm) || METADATA_IPS.has(norm)) return true;
  return classifyResolvedIp(norm) === 'metadata';
}

function isObfuscatedNumericHost(rawHost: string): boolean {
  const stripped = rawHost.trim().replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!stripped) return false;
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/.test(stripped)) return true;
  if (/^[\dx.a-f]+$/.test(stripped) && stripped.includes('.') && !net.isIPv4(stripped)) {
    return true;
  }
  return false;
}

function isPrivateIpExplicitlyAllowlisted(
  hostname: string,
  resolvedIp: string,
  cls: ResolvedIpClass,
  allowedHosts: readonly string[]
): boolean {
  const concrete = allowedHosts.filter((p) => p.trim() !== '*');
  if (concrete.length === 0) return false;
  if (concrete.some((p) => hostMatchesPattern(resolvedIp, p))) return true;
  if (net.isIP(hostname) !== 0 && concrete.some((p) => hostMatchesPattern(hostname, p))) {
    return true;
  }
  return hostname === 'localhost' && cls === 'loopback' && concrete.some((p) => hostMatchesPattern(hostname, p));
}

async function defaultDnsLookup(
  hostname: string,
  options: { all: true }
): Promise<DnsLookupEntry[]> {
  return dns.lookup(hostname, options);
}

export function checkRawUrlSafety(
  urlStr: string,
  allowedHosts: readonly string[]
): { ok: true; url: URL; hostname: string } | { ok: false; code: string; reason: string } {
  const rawMatch = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#\\]+)/.exec(urlStr.trim());
  const rawAuthority = rawMatch ? rawMatch[1] : '';
  const rawHostOnly = rawAuthority.includes('@')
    ? rawAuthority.slice(rawAuthority.lastIndexOf('@') + 1)
    : rawAuthority;
  const rawHostNoPort = rawHostOnly.startsWith('[')
    ? rawHostOnly.slice(1, rawHostOnly.indexOf(']') === -1 ? rawHostOnly.length : rawHostOnly.indexOf(']'))
    : rawHostOnly.split(':')[0];

  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { ok: false, code: 'VAULT_INVALID_URL', reason: `Invalid HTTP target URL: ${urlStr}` };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, code: 'VAULT_SSRF_PROTOCOL_BLOCKED', reason: `Disallowed URL scheme "${parsed.protocol}"` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, code: 'VAULT_URL_CREDENTIALS_BLOCKED', reason: 'Credentials embedded in target URL are forbidden.' };
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!hostname) {
    return { ok: false, code: 'VAULT_INVALID_URL', reason: 'Target URL is missing a hostname.' };
  }
  if (isObfuscatedNumericHost(rawHostNoPort)) {
    return { ok: false, code: 'VAULT_SSRF_OBFUSCATED_IP_BLOCKED', reason: `Obfuscated IP literal blocked: ${rawHostNoPort}` };
  }
  if (isCloudMetadataTarget(hostname)) {
    return { ok: false, code: 'VAULT_SSRF_METADATA_BLOCKED', reason: `Cloud metadata target is unconditionally blocked: ${hostname}` };
  }
  if (allowedHosts.length === 0 || !isHostAllowed(hostname, allowedHosts)) {
    return { ok: false, code: 'VAULT_HOST_NOT_ALLOWED', reason: `Target host "${hostname}" is not permitted by credential allowedHosts.` };
  }
  if (parsed.protocol === 'http:') {
    const concrete = allowedHosts.filter((p) => p.trim() !== '*');
    if (!concrete.some((p) => hostMatchesPattern(hostname, p))) {
      return { ok: false, code: 'VAULT_INSECURE_HTTP_BLOCKED', reason: `Plain HTTP requires explicit host allowlist entry for "${hostname}".` };
    }
  }
  return { ok: true, url: parsed, hostname };
}

/**
 * Validate HTTP(S) URL against protocol rules, credential allowedHosts, cloud metadata
 * blocklist, and DNS-resolved IP classification (blocking SSRF & DNS rebinding).
 */
export async function validateHttpTargetUrl(
  urlStr: string,
  allowedHosts: readonly string[],
  dnsLookup: DnsLookupFn = defaultDnsLookup
): Promise<HttpTargetValidationResult> {
  const precheck = checkRawUrlSafety(urlStr, allowedHosts);
  if (!precheck.ok) return precheck;

  const { url, hostname } = precheck;
  let addresses: string[];
  if (net.isIP(hostname) !== 0) {
    addresses = [hostname];
  } else {
    try {
      const records = await dnsLookup(hostname, { all: true });
      addresses = records.map((r) => r.address).filter(Boolean);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, code: 'VAULT_DNS_RESOLUTION_FAILED', reason: `DNS resolution failed for "${hostname}": ${msg}` };
    }
  }
  if (addresses.length === 0) {
    return { ok: false, code: 'VAULT_DNS_RESOLUTION_FAILED', reason: `DNS returned zero addresses for "${hostname}".` };
  }

  for (const addr of addresses) {
    const cls = classifyResolvedIp(addr);
    if (cls === 'metadata') {
      return { ok: false, code: 'VAULT_SSRF_METADATA_BLOCKED', reason: `Target "${hostname}" resolved to cloud metadata IP ${addr}.` };
    }
    if (cls !== 'public' && !isPrivateIpExplicitlyAllowlisted(hostname, addr, cls, allowedHosts)) {
      return {
        ok: false,
        code: 'VAULT_SSRF_PRIVATE_IP_BLOCKED',
        reason: `Target "${hostname}" resolved to non-public IP ${addr} (${cls}), which is not explicitly allowlisted.`
      };
    }
  }

  return { ok: true, url, hostname, resolvedAddresses: addresses };
}
