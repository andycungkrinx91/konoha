'use strict';

/**
 * Bridge Manager — manages individual bridge servers + gateway
 * Used by both the MCP server and the CLI (`konoha bridge` commands)
 */

import http = require('http');
import childProcess = require('child_process');
import path = require('path');
import configAccess = require('../config_access');
import type bridgeContext = require('./context');
import type bridgeServer = require('./server');
import type gatewayMod = require('./gateway');
import type gatewayRouter = require('./gateway_router');

interface ModuleWithResolve {
  _resolveFilename: (request: string, parent: unknown, isMain: boolean, options: unknown) => string;
}

const NodeModule = require('module') as ModuleWithResolve;
const originalResolveFilename = NodeModule._resolveFilename;
const vscodeMockPath = path.join(__dirname, 'vscode-mock.js');
NodeModule._resolveFilename = function (request: string, parent: unknown, isMain: boolean, options: unknown): string {
  if (request === 'vscode') {
    return vscodeMockPath;
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

export interface BridgeConfigRecord {
  name: string;
  port?: number;
  provider?: string;
  enabled?: boolean;
  targetUrl?: string;
  apiKey?: string;
  [key: string]: unknown;
}

interface BridgeProcessEntry {
  config: BridgeConfigRecord;
  ctx?: bridgeServer.BridgeServerContext;
  external?: boolean;
}

function runBridgeDb(args: string[]): unknown {
  const bridgeScript = path.join(__dirname, '..', 'db_bridges.py');
  const python = process.env.PYTHON_CMD || 'python3';
  const res = childProcess.spawnSync(python, [bridgeScript, ...args], { encoding: 'utf-8', timeout: 5000 });
  if (res.status !== 0) throw new Error(res.stderr || 'db_bridges.py failed');
  return JSON.parse(res.stdout);
}

function listBridges(): BridgeConfigRecord[] {
  return runBridgeDb(['--list']) as BridgeConfigRecord[];
}

function upsertBridge(bridge: BridgeConfigRecord): unknown {
  return runBridgeDb(['--upsert', JSON.stringify(bridge)]);
}

function deleteBridge(name: string): unknown {
  return runBridgeDb(['--delete', name]);
}

function setEnabled(name: string, enabled: boolean): unknown {
  return runBridgeDb(enabled ? ['--enable', name] : ['--disable', name]);
}

const PORT_BASE = 11435;
const _bridgeProcesses = new Map<string, BridgeProcessEntry>();
const GATEWAY_PORT = Number(configAccess.loadBinLib<{ GATEWAY_PORT: number }>('paths').GATEWAY_PORT);

function _isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = http.createServer();
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolve(true));
    });
    srv.on('error', () => resolve(false));
  });
}

function _clearBridgeModelsCache(): void {
  const { bridgeModelsCache } = require('./gateway_router') as typeof gatewayRouter;
  bridgeModelsCache.clear();
}

async function startBridge(config: BridgeConfigRecord): Promise<{ name: string; port: number; status: string; error?: string }> {
  const port = config.port || 11435;
  if (config.provider === 'antigravity-extension') {
    const isListening = !(await _isPortFree(port));
    if (isListening) {
      _bridgeProcesses.set(config.name, { config, external: true });
      _clearBridgeModelsCache();
      process.stderr.write(`[bridge:${config.name}] External Antigravity extension active on port ${port}.\n`);
      return { name: config.name, port, status: 'external' };
    }
  }
  const { createContext: _ctx } = require('./context') as typeof bridgeContext;
  const { startServer } = require('./server') as typeof bridgeServer;
  const baseCtx = _ctx();
  const ctx: bridgeServer.BridgeServerContext = {
    ...baseCtx,
    sidecarInfo: null,
    bridgeConfig: config,
    chatRequestsInFlight: 0,
    MAX_CONCURRENT_REQUESTS: 5,
    outputChannel: {
      appendLine: (msg: string) => process.stderr.write(`[bridge:${config.name}] ${msg}\n`),
      show: () => undefined
    }
  };

  try {
    await startServer(ctx);
    _bridgeProcesses.set(config.name, { ctx, config });
    _clearBridgeModelsCache();
    process.stderr.write(`[bridge:${config.name}] ✅ Started on port ${port}\n`);
    return { name: config.name, port, status: 'running' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('EADDRINUSE') && config.provider === 'antigravity-extension') {
      _bridgeProcesses.set(config.name, { config, external: true });
      _clearBridgeModelsCache();
      return { name: config.name, port, status: 'external' };
    }
    process.stderr.write(`[bridge:${config.name}] ❌ Failed to start on port ${port}: ${msg}\n`);
    return { name: config.name, port, status: 'error', error: msg };
  }
}

async function stopBridge(name: string): Promise<{ name: string; status: string; error?: string }> {
  const entry = _bridgeProcesses.get(name);
  if (!entry) return { name, status: 'stopped' };
  try {
    if (entry.ctx) {
      // Lazy-require (same pattern as startBridge): stopServer lives in ./server.
      const { stopServer } = require('./server') as typeof bridgeServer;
      await stopServer(entry.ctx);
    }
    _bridgeProcesses.delete(name);
    const { bridgeModelsCache } = require('./gateway_router') as typeof gatewayRouter;
    bridgeModelsCache.delete(name);
    process.stderr.write(`[bridge:${name}] ⏹️  Stopped\n`);
    return { name, status: 'stopped' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    _bridgeProcesses.delete(name);
    return { name, status: 'error', error: msg };
  }
}

async function stopAllBridges(): Promise<void> {
  const names = [..._bridgeProcesses.keys()];
  await Promise.all(names.map((n) => stopBridge(n)));
}

let _gatewayServer: Map<string, gatewayRouter.ActiveBridgeEntry> | null = null;
let _gatewayActiveBridges: Map<string, gatewayRouter.ActiveBridgeEntry> | null = null;

async function startGateway(): Promise<{ port: number; status: string; error?: string }> {
  const { startGateway: _start } = require('./gateway') as typeof gatewayMod;
  const activeBridges = new Map<string, gatewayRouter.ActiveBridgeEntry>();
  const bridges = listBridges().filter((b) => b.enabled);
  for (const b of bridges) {
    const entry = _bridgeProcesses.get(b.name);
    if (entry) {
      activeBridges.set(b.name, {
        bridgeConfig: { ...b, port: b.port || 11435 }
      });
    } else if (b.provider === 'antigravity-extension') {
      activeBridges.set(b.name, {
        bridgeConfig: { ...b, port: b.port || 11435 },
        external: true
      });
    }
  }
  try {
    await _start(activeBridges, GATEWAY_PORT);
    _gatewayActiveBridges = activeBridges;
    _gatewayServer = activeBridges;
    process.stderr.write(`[gateway] ✅ Running on port ${GATEWAY_PORT}\n`);
    return { port: GATEWAY_PORT, status: 'running' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[gateway] ❌ Failed to start on port ${GATEWAY_PORT}: ${msg}\n`);
    return { port: GATEWAY_PORT, status: 'error', error: msg };
  }
}

async function stopGateway(): Promise<{ port: number; status: string }> {
  const { stopGateway: _stop } = require('./gateway') as typeof gatewayMod;
  if (_gatewayServer) {
    await _stop();
    _gatewayServer = null;
    _gatewayActiveBridges = null;
    process.stderr.write('[gateway] ⏹️  Stopped\n');
  }
  return { port: GATEWAY_PORT, status: 'stopped' };
}

function isGatewayRunning(): boolean {
  return _gatewayServer !== null;
}

function isBridgeRunning(name: string): boolean {
  return _bridgeProcesses.has(name);
}

async function fetchGatewayModels(): Promise<unknown> {
  if (!isGatewayRunning()) {
    throw new Error('Gateway is not running');
  }
  const res = await fetch(`http://127.0.0.1:${GATEWAY_PORT}/v1/models`);
  if (!res.ok) throw new Error(`Gateway returned HTTP ${res.status}`);
  return res.json();
}

async function initFromDb(): Promise<void> {
  const bridges = listBridges().filter((b) => b.enabled);
  for (const b of bridges) {
    await startBridge(b);
  }
}

export {
  listBridges,
  upsertBridge,
  deleteBridge,
  setEnabled,
  startBridge,
  stopBridge,
  stopAllBridges,
  startGateway,
  stopGateway,
  isGatewayRunning,
  isBridgeRunning,
  fetchGatewayModels,
  initFromDb,
  GATEWAY_PORT,
  PORT_BASE,
  _bridgeProcesses
};
