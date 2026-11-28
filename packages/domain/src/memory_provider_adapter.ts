'use strict';

/**
 * packages/domain/src/memory_provider_adapter.ts — Pluggable MemoryProviderAdapter boundary.
 * Konoha native SQLite (`konoha.db`) is ALWAYS the canonical system of record.
 * GBrain is strictly an optional external adapter behind this interface.
 */

import http = require('http');
import https = require('https');

type MemoryBrainMod = typeof import('./memory_brain.js');

export interface GBrainAdapterOptions {
  endpoint?: string;
  timeoutMs?: number;
  conflictPolicy?: string;
  enabled?: boolean;
}

export interface MemoryProviderFactoryOptions {
  brainApi?: MemoryBrainMod | null;
  enableGbrain?: boolean;
  gbrain?: GBrainAdapterOptions;
}

class MemoryProviderAdapter {
  providerName: string;
  authoritative: boolean;

  constructor(name = 'base') {
    this.providerName = name;
    this.authoritative = false;
  }

  health(): Record<string, unknown> {
    return { provider: this.providerName, available: false, authoritative: this.authoritative };
  }
}

class NativeSqliteMemoryProvider extends MemoryProviderAdapter {
  _brain: MemoryBrainMod | null;

  constructor(brainApi: MemoryBrainMod | null = null) {
    super('konoha_native_sqlite');
    this.authoritative = true;
    this._brain = brainApi;
  }

  _api(): MemoryBrainMod {
    if (!this._brain) this._brain = require('./memory_brain.js') as MemoryBrainMod;
    return this._brain;
  }

  override health(): Record<string, unknown> {
    return { provider: this.providerName, available: true, authoritative: true };
  }

  save(opts: Parameters<MemoryBrainMod['remember']>[0]): ReturnType<MemoryBrainMod['remember']> {
    return this._api().remember(opts);
  }

  query(opts: Parameters<MemoryBrainMod['recall']>[0]): ReturnType<MemoryBrainMod['recall']> {
    return this._api().recall(opts);
  }

  queryAsync(opts: Parameters<MemoryBrainMod['recallAsync']>[0]): ReturnType<MemoryBrainMod['recallAsync']> {
    return this._api().recallAsync(opts);
  }

  list(opts: Parameters<MemoryBrainMod['listKnowledge']>[0]): ReturnType<MemoryBrainMod['listKnowledge']> {
    return this._api().listKnowledge(opts);
  }

  correct(opts: Parameters<MemoryBrainMod['correctMemory']>[0]): ReturnType<MemoryBrainMod['correctMemory']> {
    return this._api().correctMemory(opts);
  }

  withdraw(opts: Parameters<MemoryBrainMod['withdrawMemory']>[0]): ReturnType<MemoryBrainMod['withdrawMemory']> {
    return this._api().withdrawMemory(opts);
  }

  delete(id: string | number, opts?: Parameters<MemoryBrainMod['deleteKnowledge']>[1]): ReturnType<MemoryBrainMod['deleteKnowledge']> {
    return this._api().deleteKnowledge(id, opts);
  }
}

class GBrainMemoryAdapter extends MemoryProviderAdapter {
  endpoint: string;
  timeoutMs: number;
  conflictPolicy: string;
  enabled: boolean;

  constructor(options: GBrainAdapterOptions = {}) {
    super('gbrain_optional');
    this.authoritative = false;
    this.endpoint = options.endpoint || process.env.KONOHA_GBRAIN_URL || '';
    this.timeoutMs = Number(options.timeoutMs) || 2000;
    this.conflictPolicy = options.conflictPolicy || 'native_wins';
    this.enabled = Boolean(this.endpoint && options.enabled !== false);
  }

  override health(): Record<string, unknown> {
    if (!this.enabled || !this.endpoint) {
      return {
        provider: this.providerName,
        available: false,
        enabled: false,
        authoritative: false,
        conflict_policy: this.conflictPolicy,
        reason: 'gbrain_not_configured'
      };
    }
    return {
      provider: this.providerName,
      available: false,
      enabled: true,
      authoritative: false,
      conflict_policy: this.conflictPolicy,
      endpoint: this.endpoint,
      reason: 'remote_probe_not_run'
    };
  }

  async syncSnapshotToExternal(records: unknown[] = []): Promise<Record<string, unknown>> {
    if (!this.enabled || !this.endpoint) {
      return {
        ok: false,
        skipped: true,
        provider: this.providerName,
        authoritative_store: 'konoha_native_sqlite',
        reason: 'gbrain_not_configured'
      };
    }
    return new Promise((resolve) => {
      try {
        const parsed = new URL(this.endpoint);
        const client = parsed.protocol === 'https:' ? https : http;
        const body = JSON.stringify({
          source: 'konoha',
          conflict_policy: this.conflictPolicy,
          records: Array.isArray(records) ? records : []
        });
        const req = client.request(
          parsed,
          {
            method: 'POST',
            timeout: this.timeoutMs,
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body)
            }
          },
          (res) => {
            let text = '';
            res.on('data', (c) => { if (text.length < 4096) text += String(c); });
            res.on('end', () => {
              const status = res.statusCode ?? 0;
              resolve({
                ok: status >= 200 && status < 300,
                status: res.statusCode,
                provider: this.providerName,
                authoritative_store: 'konoha_native_sqlite',
                conflict_policy: this.conflictPolicy,
                response: text
              });
            });
          }
        );
        req.on('timeout', () => {
          req.destroy();
          resolve({ ok: false, provider: this.providerName, authoritative_store: 'konoha_native_sqlite', reason: 'timeout' });
        });
        req.on('error', (err) => {
          resolve({ ok: false, provider: this.providerName, authoritative_store: 'konoha_native_sqlite', reason: err.message });
        });
        req.write(body);
        req.end();
      } catch (err) {
        resolve({ ok: false, provider: this.providerName, authoritative_store: 'konoha_native_sqlite', reason: (err as Error).message });
      }
    });
  }
}

function getMemoryProvider(options: MemoryProviderFactoryOptions = {}): {
  primary: NativeSqliteMemoryProvider;
  optionalExternal: GBrainMemoryAdapter | null;
  status: () => { primary: Record<string, unknown>; optional_external: Record<string, unknown> };
} {
  const nativeProvider = new NativeSqliteMemoryProvider(options.brainApi || null);
  const gbrainAdapter = options.enableGbrain || process.env.KONOHA_GBRAIN_URL
    ? new GBrainMemoryAdapter(options.gbrain || {})
    : null;
  return {
    primary: nativeProvider,
    optionalExternal: gbrainAdapter,
    status() {
      return {
        primary: nativeProvider.health(),
        optional_external: gbrainAdapter ? gbrainAdapter.health() : { provider: 'gbrain_optional', enabled: false, available: false, authoritative: false }
      };
    }
  };
}

export {
  MemoryProviderAdapter,
  NativeSqliteMemoryProvider,
  GBrainMemoryAdapter,
  getMemoryProvider
};
