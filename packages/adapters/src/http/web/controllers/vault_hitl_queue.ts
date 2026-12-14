/**
 * In-memory Human-in-the-Loop (HITL) approval queue for Vault broker executions.
 *
 * Pending requests expire automatically after TTL (default 120s) with fail-closed
 * rejection and push real-time SSE notifications through the registered Web UI broadcaster.
 */

'use strict';

import * as crypto from 'node:crypto';
import type { VaultCredentialKind } from '@konoha/contracts';
import type { VaultHitlContext } from '@konoha/domain/vault';
import { swallow } from '@konoha/kernel';

const DEFAULT_HITL_TTL_MS = 120_000;
export const MAX_PENDING_HITL = 25;

export type VaultHitlDecision = 'approved' | 'rejected';
export type VaultHitlBroadcaster = (type: string, data: unknown) => void;

export interface VaultHitlPendingItem {
  id: string;
  credentialName: string;
  kind: VaultCredentialKind;
  tool: string;
  targetHost: string;
  commandSummary: string;
  reason: string;
  createdAt: string;
  expiresAt: string;
}

interface PendingEntry {
  item: VaultHitlPendingItem;
  resolve: (decision: VaultHitlDecision) => void;
  timer: NodeJS.Timeout;
  settled: boolean;
}

const pendingQueue = new Map<string, PendingEntry>();
let activeBroadcaster: VaultHitlBroadcaster | null = null;

function notifyBroadcaster(type: string, data: unknown): void {
  if (!activeBroadcaster) return;
  try {
    activeBroadcaster(type, data);
  } catch (err) {
    swallow(err, `vault_hitl_queue:${type}`);
  }
}

export function registerVaultHitlBroadcaster(fn: VaultHitlBroadcaster | null): void {
  activeBroadcaster = fn;
}

export function hasVaultHitlBroadcaster(): boolean {
  return activeBroadcaster !== null;
}

function finalizePendingEntry(
  id: string,
  decision: VaultHitlDecision,
  timedOut: boolean
): VaultHitlPendingItem | null {
  const entry = pendingQueue.get(id);
  if (!entry || entry.settled) return null;
  entry.settled = true;
  clearTimeout(entry.timer);
  pendingQueue.delete(id);
  entry.resolve(decision);
  notifyBroadcaster('vault_hitl_resolved', {
    id,
    decision,
    timedOut,
    credentialName: entry.item.credentialName,
    resolvedAt: new Date().toISOString()
  });
  return entry.item;
}

function pruneExpiredPendingEntries(nowMs: number): void {
  for (const [id, entry] of pendingQueue.entries()) {
    if (Date.parse(entry.item.expiresAt) <= nowMs) {
      finalizePendingEntry(id, 'rejected', true);
    }
  }
}

export function createPendingVaultHitl(
  context: VaultHitlContext,
  timeoutMs: number = DEFAULT_HITL_TTL_MS
): { id: string; item: VaultHitlPendingItem; promise: Promise<VaultHitlDecision> } {
  const now = Date.now();
  pruneExpiredPendingEntries(now);
  if (pendingQueue.size >= MAX_PENDING_HITL) {
    throw new Error(
      `VAULT_HITL_QUEUE_FULL: pending HITL approval queue reached capacity (${MAX_PENDING_HITL}); failing closed.`
    );
  }
  const effectiveTtl = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? Math.floor(timeoutMs)
    : DEFAULT_HITL_TTL_MS;
  const id = `vhitl_${crypto.randomBytes(8).toString('hex')}`;
  const item: VaultHitlPendingItem = {
    id,
    credentialName: context.credentialName,
    kind: context.kind,
    tool: context.tool,
    targetHost: context.targetHost,
    commandSummary: context.commandSummary,
    reason: context.reason,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + effectiveTtl).toISOString()
  };

  let resolver: (decision: VaultHitlDecision) => void = () => undefined;
  const promise = new Promise<VaultHitlDecision>((resolve) => {
    resolver = resolve;
  });

  const timer = setTimeout(() => {
    finalizePendingEntry(id, 'rejected', true);
  }, effectiveTtl);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  pendingQueue.set(id, {
    item,
    resolve: resolver,
    timer,
    settled: false
  });
  notifyBroadcaster('vault_hitl_pending', item);
  return { id, item, promise };
}

export async function requestVaultHitlApproval(
  context: VaultHitlContext,
  timeoutMs: number = DEFAULT_HITL_TTL_MS
): Promise<VaultHitlDecision> {
  return await createPendingVaultHitl(context, timeoutMs).promise;
}

export function listPendingVaultHitl(): VaultHitlPendingItem[] {
  pruneExpiredPendingEntries(Date.now());
  const items: VaultHitlPendingItem[] = [];
  for (const entry of pendingQueue.values()) {
    items.push({ ...entry.item });
  }
  return items;
}

export function resolveVaultHitlDecision(
  id: string,
  decision: VaultHitlDecision
): { ok: boolean; id: string; decision: VaultHitlDecision; item?: VaultHitlPendingItem } {
  const normalizedId = typeof id === 'string' ? id.trim() : '';
  if (!normalizedId || (decision !== 'approved' && decision !== 'rejected')) {
    return { ok: false, id: normalizedId, decision: 'rejected' };
  }
  const item = finalizePendingEntry(normalizedId, decision, false);
  if (!item) {
    return { ok: false, id: normalizedId, decision };
  }
  return { ok: true, id: normalizedId, decision, item };
}

export function clearPendingVaultHitl(): void {
  for (const id of Array.from(pendingQueue.keys())) {
    finalizePendingEntry(id, 'rejected', false);
  }
}
