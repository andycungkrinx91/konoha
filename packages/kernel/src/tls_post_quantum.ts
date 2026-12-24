/**
 * Post-quantum TLS 1.3 key-exchange preferences and runtime key-exchange classification.
 *
 * Prefers hybrid ML-KEM key exchange (X25519MLKEM768) when supported by the
 * underlying Node.js / OpenSSL runtime, while falling back cleanly to classical
 * ECDHE groups without ever misreporting classical fallback as post-quantum protected.
 */

'use strict';

import * as tls from 'node:tls';
import type * as https from 'node:https';

export const POST_QUANTUM_TLS_GROUPS = [
  'X25519MLKEM768',
  'SecP256r1MLKEM768',
  'SecP384r1MLKEM1024'
] as const;

export const CLASSICAL_TLS_GROUPS = [
  'X25519',
  'prime256v1',
  'secp384r1',
  'secp521r1',
  'X448'
] as const;

export const PREFERRED_HYBRID_PQ_ECDH_CURVE = 'X25519MLKEM768:X25519:prime256v1:secp384r1';
export const CLASSICAL_FALLBACK_ECDH_CURVE = 'X25519:prime256v1:secp384r1';

const HYBRID_PQ_TLS_GROUP_RE = /mlkem|kyber/i;
const CLASSICAL_TLS_GROUP_RE = /^(?:x25519|x448|prime256v1|secp256r1|secp384r1|secp521r1|p-256|p-384|p-521|dh|ffdhe\d+)$/i;

export type TlsKeyExchangeClass = 'hybrid_pq' | 'classical_fallback' | 'unknown';

export interface EphemeralKeyInfoLike {
  type?: string;
  name?: string;
  size?: number;
}

export interface TlsKeyExchangeClassification {
  readonly classification: TlsKeyExchangeClass;
  readonly group: string | null;
  readonly keyType: string | null;
  readonly isPostQuantumProtected: boolean;
}

export interface TlsSocketLike {
  getProtocol?: () => string | null;
  getEphemeralKeyInfo?: () => EphemeralKeyInfoLike | Record<string, never> | null;
}

export interface TlsSocketKeyExchangeInspection extends TlsKeyExchangeClassification {
  readonly protocol: string | null;
}

export interface RuntimeTlsPqCapabilities {
  readonly nodeVersion: string;
  readonly opensslVersion: string | null;
  readonly defaultEcdhCurve: string;
  readonly defaultMinVersion: string;
  readonly defaultMaxVersion: string;
  readonly hybridPqSupported: boolean;
  readonly supportedHybridGroups: readonly string[];
  readonly preferredEcdhCurve: string;
}

const groupSupportCache = new Map<string, boolean>();
let cachedCapabilities: RuntimeTlsPqCapabilities | null = null;

/**
 * Probe whether the active OpenSSL build accepts a TLS key-exchange group in `ecdhCurve`.
 */
export function isTlsGroupSupported(group: string): boolean {
  const normalized = typeof group === 'string' ? group.trim() : '';
  if (!normalized) return false;
  const cached = groupSupportCache.get(normalized);
  if (cached !== undefined) return cached;
  let supported = false;
  try {
    tls.createSecureContext({ ecdhCurve: normalized });
    supported = true;
  } catch {
    supported = false;
  }
  groupSupportCache.set(normalized, supported);
  return supported;
}

/**
 * Inspect the running Node.js / OpenSSL TLS hybrid PQ capabilities and compute
 * the safe outbound `ecdhCurve` preference list for this runtime.
 */
export function probeRuntimeTlsPqCapabilities(): RuntimeTlsPqCapabilities {
  if (cachedCapabilities) return cachedCapabilities;
  const supportedHybridGroups = POST_QUANTUM_TLS_GROUPS.filter((group) => isTlsGroupSupported(group));
  const hybridPqSupported = supportedHybridGroups.length > 0;
  let preferredEcdhCurve = CLASSICAL_FALLBACK_ECDH_CURVE;
  if (supportedHybridGroups.includes('X25519MLKEM768')) {
    preferredEcdhCurve = PREFERRED_HYBRID_PQ_ECDH_CURVE;
  } else if (supportedHybridGroups.length > 0) {
    preferredEcdhCurve = `${supportedHybridGroups[0]}:${CLASSICAL_FALLBACK_ECDH_CURVE}`;
  }
  cachedCapabilities = Object.freeze({
    nodeVersion: process.version,
    opensslVersion: process.versions.openssl || null,
    defaultEcdhCurve: tls.DEFAULT_ECDH_CURVE,
    defaultMinVersion: tls.DEFAULT_MIN_VERSION,
    defaultMaxVersion: tls.DEFAULT_MAX_VERSION,
    hybridPqSupported,
    supportedHybridGroups: Object.freeze(supportedHybridGroups),
    preferredEcdhCurve
  });
  return cachedCapabilities;
}

/** Return the preferred outbound `ecdhCurve` string supported by the current runtime. */
export function getPreferredTlsEcdhCurve(): string {
  return probeRuntimeTlsPqCapabilities().preferredEcdhCurve;
}

/**
 * Attach the runtime-verified hybrid-PQ `ecdhCurve` preference to outbound TLS/HTTPS options
 * without overriding an explicit caller-provided `ecdhCurve`.
 */
export function buildPostQuantumTlsClientOptions<
  T extends tls.ConnectionOptions | https.RequestOptions
>(baseOptions?: T): T & { ecdhCurve: string } {
  const existing = baseOptions ? { ...baseOptions } : ({} as T);
  const existingCurve = typeof existing.ecdhCurve === 'string' && existing.ecdhCurve.trim()
    ? existing.ecdhCurve
    : getPreferredTlsEcdhCurve();
  return {
    ...existing,
    ecdhCurve: existingCurve
  };
}

/**
 * Classify a negotiated TLS socket's ephemeral key-exchange descriptor.
 * Classical fallback groups are always reported as `classical_fallback` with
 * `isPostQuantumProtected: false`.
 */
export function classifyTlsKeyExchange(
  ephemeralKeyInfo: EphemeralKeyInfoLike | Record<string, never> | null | undefined
): TlsKeyExchangeClassification {
  if (!ephemeralKeyInfo || typeof ephemeralKeyInfo !== 'object') {
    return {
      classification: 'unknown',
      group: null,
      keyType: null,
      isPostQuantumProtected: false
    };
  }
  const rawName = 'name' in ephemeralKeyInfo && typeof ephemeralKeyInfo.name === 'string'
    ? ephemeralKeyInfo.name.trim()
    : '';
  const rawType = 'type' in ephemeralKeyInfo && typeof ephemeralKeyInfo.type === 'string'
    ? ephemeralKeyInfo.type.trim()
    : '';
  const group = rawName || null;
  const keyType = rawType || null;

  if (group && HYBRID_PQ_TLS_GROUP_RE.test(group)) {
    return {
      classification: 'hybrid_pq',
      group,
      keyType,
      isPostQuantumProtected: true
    };
  }
  if ((group && CLASSICAL_TLS_GROUP_RE.test(group)) || keyType === 'ECDH' || keyType === 'DH') {
    return {
      classification: 'classical_fallback',
      group,
      keyType,
      isPostQuantumProtected: false
    };
  }
  return {
    classification: 'unknown',
    group,
    keyType,
    isPostQuantumProtected: false
  };
}

/**
 * Inspect a live `tls.TLSSocket` (or compatible mock) and return both its negotiated
 * TLS protocol version and post-quantum key-exchange classification.
 */
export function inspectTlsSocketKeyExchange(
  socket: TlsSocketLike | null | undefined
): TlsSocketKeyExchangeInspection {
  const protocol = typeof socket?.getProtocol === 'function' ? (socket.getProtocol() || null) : null;
  const rawInfo = typeof socket?.getEphemeralKeyInfo === 'function' ? socket.getEphemeralKeyInfo() : null;
  const classified = classifyTlsKeyExchange(rawInfo);
  if (classified.classification === 'hybrid_pq' && protocol && protocol !== 'TLSv1.3') {
    return {
      protocol,
      classification: 'unknown',
      group: classified.group,
      keyType: classified.keyType,
      isPostQuantumProtected: false
    };
  }
  return {
    protocol,
    ...classified
  };
}

/** Clear memoized runtime TLS capability probe results (intended for tests). */
export function resetTlsPqCapabilityCache(): void {
  groupSupportCache.clear();
  cachedCapabilities = null;
}
