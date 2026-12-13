/**
 * Pure IPv4 CIDR parsing and host pattern matching primitives.
 *
 * Layer: primitives (ADR-0001) — zero dependencies.
 */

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
  const prefixRaw = cidr.slice(slash + 1);
  if (!/^\d{1,2}$/.test(prefixRaw)) return false;
  const baseIp = ipv4ToInt(cidr.slice(0, slash));
  const targetIp = ipv4ToInt(ip);
  const prefix = Number(prefixRaw);
  if (baseIp === null || targetIp === null || prefix < 0 || prefix > 32) {
    return false;
  }
  if (prefix === 0) return true;
  const mask = (~0 << (32 - prefix)) >>> 0;
  return ((baseIp & mask) >>> 0) === ((targetIp & mask) >>> 0);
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
