'use strict';

import * as fs from 'node:fs';
import * as net from 'node:net';
import { swallow } from './swallowed_error';

export interface BridgeRecord {
  name: string;
  port: number;
  provider: string;
  enabled: boolean;
  targetUrl: string | null;
  apiKey: string | null;
  supportsStreamUsage?: boolean;
  disabled?: boolean;
}

export interface BridgeOutputChannel {
  appendLine: (msg: string) => void;
  // Both are optional: call sites already guard them (`?.show?.()`), and the
  // embedded bridge has no output panel to reveal or tear down.
  show?: () => void;
  dispose?: () => void;
}

export interface BridgeContext {
  bridgeConfig?: BridgeRecord;
  outputChannel?: BridgeOutputChannel;
}

export interface ActiveBridgeEntry {
  bridgeConfig: BridgeRecord;
  ctx?: BridgeContext;
  external?: boolean;
}

export interface DaemonHandles {
  pollInterval: ReturnType<typeof setInterval> | null;
  watcher: fs.FSWatcher | null;
}

interface BridgeRow {
  name: string;
  port: number;
  provider: string;
  enabled: number;
  targetUrl: string | null;
  apiKey: string | null;
  supportsStreamUsage: number | null;
}

export function validateBridgeTargetUrl(b: BridgeRecord, serverName: string): void {
  if (!b.targetUrl || (b.provider !== 'openai' && b.provider !== 'openai-compatible')) return;
  try {
    const u = new URL(b.targetUrl);
    const host = u.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (u.protocol !== 'https:' && !isLoopback) {
      process.stderr.write(`[mcp ${serverName}] bridge "${b.name}" targetUrl must be https:// — refusing to load (got ${u.protocol})\n`);
      b.disabled = true;
    }
  } catch (urlErr) {
    swallow(urlErr, 'file_tools_mcp_bridges.validate_target_url');
    b.disabled = true;
  }
}

function _rowToBridgeRecord(
  r: BridgeRow,
  serverName: string,
  vault: typeof import('./crypto_vault')
): BridgeRecord {
  let apiKey = r.apiKey;
  let decryptFailed = false;
  if (apiKey && vault.isEncrypted(apiKey)) {
    try {
      apiKey = vault.decryptSecret(apiKey);
    } catch (decErr) {
      decryptFailed = true;
      process.stderr.write(`[mcp ${serverName}] bridge "${r.name}" apiKey decryption failed: ${(decErr as Error).message}\n`);
      apiKey = null;
    }
  }
  const bridge: BridgeRecord = {
    name: r.name,
    port: r.port,
    provider: r.provider,
    enabled: Boolean(r.enabled),
    targetUrl: r.targetUrl,
    apiKey
  };
  if (decryptFailed) bridge.disabled = true;
  if (r.supportsStreamUsage !== null && r.supportsStreamUsage !== undefined) {
    bridge.supportsStreamUsage = Boolean(r.supportsStreamUsage);
  }
  return bridge;
}

export function loadBridgesFromMcp(serverName: string, bridgePort: number): BridgeRecord[] {
  let conn: { prepare: (sql: string) => { all: () => BridgeRow[] }; close: () => void } | null = null;
  try {
    const db = require('./db') as { getConnection: () => typeof conn };
    const vault = require('./crypto_vault') as typeof import('./crypto_vault');
    conn = db.getConnection();
    const rows = conn!.prepare(
      'SELECT name, port, provider, enabled, target_url AS targetUrl, api_key AS apiKey, supports_stream_usage AS supportsStreamUsage FROM bridges'
    ).all();
    const existing: BridgeRecord[] = rows.map((r) => _rowToBridgeRecord(r, serverName, vault));
    for (const b of existing) {
      validateBridgeTargetUrl(b, serverName);
    }
    return existing.map((b) => {
      if (b.provider === 'antigravity-extension' && !b.targetUrl) {
        b.targetUrl = `http://127.0.0.1:${bridgePort}`;
      }
      return b;
    });
  } catch (err) {
    process.stderr.write(`[mcp ${serverName}] SQLite bridge load error: ${(err as Error).message}\n`);
    return [];
  } finally {
    if (conn) {
      try { conn.close(); } catch (closeErr) { swallow(closeErr, 'file_tools_mcp_bridges.close_conn'); }
    }
  }
}

function checkPortListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(300);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => { socket.destroy(); resolve(false); });
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
    socket.connect(port, '127.0.0.1');
  });
}

function _buildBridgeOutputChannel(name: string): BridgeOutputChannel {
  // The bridge logs to stderr; it has no output panel to reveal or tear down, so
  // the channel implements only the one method `BridgeOutputChannel` requires.
  return {
    appendLine: (msg: string) => process.stderr.write(`[bridge:${name}] ${msg}\n`)
  };
}

async function stopObsoleteBridges(
  bridgesMap: Map<string, ActiveBridgeEntry>,
  enabledNames: Set<string>,
  stopServer: (ctx: BridgeContext) => Promise<void>
): Promise<void> {
  for (const name of bridgesMap.keys()) {
    const active = bridgesMap.get(name);
    if (!enabledNames.has(name)) {
      process.stderr.write(`[bridge:${name}] Stopping bridge (bridge disabled in bridges.json).\n`);
      try {
        if (active?.ctx) await stopServer(active.ctx);
        process.stderr.write(`[bridge:${name}] Bridge server stopped.\n`);
      } catch (err) {
        process.stderr.write(`[bridge:${name}] Error stopping server: ${(err as Error).message}\n`);
      }
      bridgesMap.delete(name);
    }
  }
}

/**
 * Starts one bridge and registers it. A bridge we just started is not external;
 * `adoptOnPortBusy` decides whether a busy port means "another process owns it"
 * (external roster) or "keep our entry and retry later" (embedded roster).
 */
async function startBridgeServer(
  b: BridgeRecord,
  bridgesMap: Map<string, ActiveBridgeEntry>,
  createContext: () => BridgeContext,
  startServer: (ctx: BridgeContext) => Promise<void>,
  adoptOnPortBusy: boolean
): Promise<void> {
  const ctx = createContext();
  ctx.bridgeConfig = b;
  ctx.outputChannel = _buildBridgeOutputChannel(b.name);
  try {
    await startServer(ctx);
    bridgesMap.set(b.name, { bridgeConfig: b, ctx, external: false });
  } catch (err) {
    _recordBridgeStartFailure(bridgesMap, b, ctx, err, {
      external: adoptOnPortBusy,
      logPrefix: 'Failed to start bridge server',
      dropOnFailure: false
    });
  }
}

async function syncExternalBridges(
  externalBridges: BridgeRecord[],
  bridgesMap: Map<string, ActiveBridgeEntry>,
  createContext: () => BridgeContext,
  startServer: (ctx: BridgeContext) => Promise<void>,
  bridgePort: number
): Promise<void> {
  for (const b of externalBridges) {
    const port = b.port || bridgePort;
    const existing = bridgesMap.get(b.name);
    if (existing?.ctx && !existing.external) continue;

    const isListening = await checkPortListening(port);
    if (isListening) {
      bridgesMap.set(b.name, { bridgeConfig: b, external: true });
    } else {
      await startBridgeServer(b, bridgesMap, createContext, startServer, true);
    }
  }
}

async function reloadEmbeddedBridge(
  b: BridgeRecord,
  active: ActiveBridgeEntry,
  bridgesMap: Map<string, ActiveBridgeEntry>,
  createContext: () => BridgeContext,
  startServer: (ctx: BridgeContext) => Promise<void>,
  stopServer: (ctx: BridgeContext) => Promise<void>
): Promise<void> {
  process.stderr.write(`[bridge:${b.name}] Configuration changed. Reloading...\n`);
  let ctx: BridgeContext | null = null;
  try {
    if (active.ctx) await stopServer(active.ctx);
    await new Promise((r) => setTimeout(r, 200));
    process.stderr.write(`[bridge:${b.name}] Old server stopped. Starting on port ${b.port} (${b.provider})...\n`);

    ctx = createContext();
    ctx.bridgeConfig = b;
    ctx.outputChannel = _buildBridgeOutputChannel(b.name);

    await startServer(ctx);
    bridgesMap.set(b.name, { bridgeConfig: b, ctx });
  } catch (err) {
    _recordBridgeStartFailure(bridgesMap, b, ctx, err, {
      external: false,
      logPrefix: 'Error during reload',
      dropOnFailure: true
    });
  }
}

/**
 * Records a bridge start failure. `EADDRINUSE` means another process already
 * serves the port, so the entry stays registered; any other error is logged and,
 * for the reload path, dropped so the next sync retries from scratch.
 */
function _recordBridgeStartFailure(
  bridgesMap: Map<string, ActiveBridgeEntry>,
  b: BridgeRecord,
  ctx: BridgeContext | null,
  err: unknown,
  opts: { external: boolean; logPrefix: string; dropOnFailure: boolean }
): void {
  const msg = (err as Error).message;
  // A start that failed before it produced a context has nothing to register,
  // even when the port was busy.
  if (msg.includes('EADDRINUSE') && ctx) {
    bridgesMap.set(b.name, {
      bridgeConfig: b,
      ctx,
      ...(opts.external ? { external: true } : {})
    });
    return;
  }
  process.stderr.write(`[bridge:${b.name}] ${opts.logPrefix}: ${msg}\n`);
  if (opts.dropOnFailure) bridgesMap.delete(b.name);
}



async function syncEmbeddedBridges(
  embeddedBridges: BridgeRecord[],
  bridgesMap: Map<string, ActiveBridgeEntry>,
  createContext: () => BridgeContext,
  startServer: (ctx: BridgeContext) => Promise<void>,
  stopServer: (ctx: BridgeContext) => Promise<void>
): Promise<void> {
  for (const b of embeddedBridges) {
    let active: ActiveBridgeEntry | null = bridgesMap.get(b.name) || null;
    if (active?.external) {
      bridgesMap.delete(b.name);
      active = null;
    }
    if (!active) {
      await startBridgeServer(b, bridgesMap, createContext, startServer, false);
    } else {
      const old = active.bridgeConfig;
      const configChanged = old.port !== b.port || old.provider !== b.provider || old.targetUrl !== b.targetUrl || old.apiKey !== b.apiKey;
      if (configChanged) {
        await reloadEmbeddedBridge(b, active, bridgesMap, createContext, startServer, stopServer);
      }
    }
  }
}

export function createBridgeDaemonManager(opts: {
  serverName: string;
  dbPath: string;
  bridgePort: number;
  gatewayPort: number;
}): { startDaemonBackgroundServices: () => DaemonHandles } {
  const { serverName, dbPath, bridgePort, gatewayPort } = opts;
  const activeBridges = new Map<string, ActiveBridgeEntry>();
  let isSyncing = false;
  let syncPending = false;
  let lastConfigSignature = '';

  async function syncBridges(): Promise<void> {
    if (isSyncing) {
      syncPending = true;
      return;
    }
    isSyncing = true;

    try {
      const bridges = loadBridgesFromMcp(serverName, bridgePort);
      const nextSignature = JSON.stringify(bridges.map((b) => ({
        name: b.name,
        enabled: b.enabled,
        port: b.port,
        provider: b.provider,
        targetUrl: b.targetUrl,
        apiKey: b.apiKey
      })));
      if (nextSignature === lastConfigSignature && activeBridges.size === bridges.filter((b) => b.enabled).length) {
        return;
      }
      lastConfigSignature = nextSignature;
      const { createContext } = require('./bridge/context') as { createContext: () => BridgeContext };
      const { startServer, stopServer } = require('./bridge/server') as {
        startServer: (ctx: BridgeContext) => Promise<void>;
        stopServer: (ctx: BridgeContext) => Promise<void>;
      };

      const enabledBridges = bridges.filter((b) => b.enabled);
      const embeddedBridges = enabledBridges.filter((b) => b.provider !== 'antigravity-extension');
      const externalBridges = enabledBridges.filter((b) => b.provider === 'antigravity-extension');
      const enabledNames = new Set(enabledBridges.map((b) => b.name));

      await stopObsoleteBridges(activeBridges, enabledNames, stopServer);
      await syncExternalBridges(externalBridges, activeBridges, createContext, startServer, bridgePort);
      await syncEmbeddedBridges(embeddedBridges, activeBridges, createContext, startServer, stopServer);
    } finally {
      isSyncing = false;
      if (syncPending) {
        syncPending = false;
        syncBridges().catch((err: Error) => {
          process.stderr.write(`[bridge] Pending sync failed: ${err.message}\n`);
        });
      }
    }
  }

  function _onDbWatchEvent(eventType: string): void {
    if (eventType !== 'change') return;
    syncBridges().catch((err: Error) => {
      process.stderr.write(`[bridge] Watcher sync failed: ${err.message}\n`);
    });
  }

  function setupDbWatcher(pathStr: string): fs.FSWatcher | null {
    if (!fs.existsSync(pathStr)) return null;
    const watcher = fs.watch(pathStr, _onDbWatchEvent);
    watcher.on('error', (err: Error) => {
      process.stderr.write(`[bridge] Watcher error on ${pathStr}: ${err.message}\n`);
    });
    return watcher;
  }

  function startDaemonBackgroundServices(): DaemonHandles {
    syncBridges()
      .then(() => {
        const { startGateway } = require('./bridge/gateway') as {
          startGateway: (bridges: Map<string, ActiveBridgeEntry>, port: number) => Promise<void>;
        };
        return startGateway(activeBridges, gatewayPort);
      })
      .catch((err: Error) => {
        process.stderr.write(`[bridge] Initial sync / gateway failed: ${err.message}\n`);
      });

    const pollInterval = setInterval(() => {
      syncBridges().catch((err: Error) => {
        process.stderr.write(`[bridge] Polling sync failed: ${err.message}\n`);
      });
    }, 5000);

    let watcher: fs.FSWatcher | null = null;
    try {
      watcher = setupDbWatcher(dbPath);
    } catch (err) {
      require('./swallowed_error').swallow(err, 'bridge#setupDbWatcher');
    }
    return { pollInterval, watcher };
  }

  return { startDaemonBackgroundServices };
}
