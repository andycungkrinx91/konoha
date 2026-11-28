import { log, sendJson, type BridgeUiContext, type BridgeOutputChannel, type JsonResponseLike } from '../utils';
import { MODEL_MAP, DEFAULT_MODEL_KEY } from '../models';
import { discoverSidecar, type SidecarDiscoveryContext, type SidecarInfo } from '../sidecar/discovery';
import { makeH2JsonCall, makeConnectRpcCallOnPort } from '../sidecar/rpc';

interface VscodeLmModel {
  id: string;
  vendor: string;
  family: string;
  name: string;
}

interface VscodeDebugLike {
  lm?: {
    selectChatModels?: (selector: Record<string, unknown>) => Promise<VscodeLmModel[]>;
  };
  chat?: {
    createChatParticipant?: unknown;
  };
  workspace: {
    getConfiguration(section: string): { get<T>(key: string, defaultValue: T): T };
  };
  commands: {
    getCommands(filterInternal?: boolean): Promise<string[]>;
  };
}

let vscode: VscodeDebugLike;
try {
  vscode = require('vscode') as VscodeDebugLike;
} catch {
  vscode = require('../vscode-mock') as VscodeDebugLike;
}

export interface DebugBridgeContext extends BridgeUiContext, SidecarDiscoveryContext {
  outputChannel?: BridgeOutputChannel & { show?: () => void };
  interceptedCsrf?: string | null;
  interceptedPort?: number | null;
  chatRequestsInFlight?: number;
  lastUserMessageHash?: string | null;
  lastResponseTimestamp?: number;
  server?: unknown;
}

interface ConnectTestEntry {
  port: number;
  service: string;
  success: boolean;
  sample?: string;
  error?: string;
}

interface DebugSidecarResult extends Partial<SidecarInfo> {
  error?: string;
  connectTests?: ConnectTestEntry[];
}

interface DebugPayload {
  sidecar: DebugSidecarResult;
  interceptedAuth: {
    hasCsrf: boolean;
    csrfPrefix: string | null;
    port: number | null | undefined;
  };
  lm: {
    available?: boolean;
    models?: VscodeLmModel[];
    error?: string;
  };
  chatAPI: { available: boolean };
  bridge?: {
    chatRequestsInFlight: number | undefined;
    lastUserMessageHash: string | null | undefined;
    timeSinceLastResponseSec: number;
    uptimeSec: number;
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function handleDebug(ctx: DebugBridgeContext, _req: unknown, res: JsonResponseLike): Promise<void> {
  const result: DebugPayload = {
    sidecar: {},
    interceptedAuth: {
      hasCsrf: Boolean(ctx.interceptedCsrf),
      csrfPrefix: ctx.interceptedCsrf ? `${ctx.interceptedCsrf.substring(0, 8)}...` : null,
      port: ctx.interceptedPort,
    },
    lm: {},
    chatAPI: { available: Boolean(vscode.chat && typeof vscode.chat.createChatParticipant === 'function') },
  };

  const now = Date.now();
  const lastRespTs = typeof ctx.lastResponseTimestamp === 'number' ? ctx.lastResponseTimestamp : now;
  result.bridge = {
    chatRequestsInFlight: ctx.chatRequestsInFlight,
    lastUserMessageHash: ctx.lastUserMessageHash,
    timeSinceLastResponseSec: Math.round((now - lastRespTs) / 1000),
    uptimeSec: Math.round((now - (ctx.lastResponseTimestamp || now)) / 1000),
  };

  const info = await discoverSidecar(ctx);
  result.sidecar = info ? { ...info } : { error: 'Not found' };

  try {
    if (vscode.lm && typeof vscode.lm.selectChatModels === 'function') {
      const models = await vscode.lm.selectChatModels({});
      result.lm = {
        available: true,
        models: (models || []).map((m) => ({ id: m.id, vendor: m.vendor, family: m.family, name: m.name })),
      };
    }
  } catch (err) {
    result.lm = { error: errorMessage(err) };
  }

  if (info) {
    const tests: ConnectTestEntry[] = [];
    const extCsrf = info.csrfTokens[info.csrfTokens.length - 1] || '';
    try {
      await makeConnectRpcCallOnPort(
        info.extensionServerPort,
        extCsrf,
        info.certPath,
        '/exa.extension_server_pb.ExtensionServerService/PlaySound',
        '{}',
      );
      tests.push({ port: info.extensionServerPort, service: 'ExtensionServerService', success: true });
    } catch (err) {
      tests.push({
        port: info.extensionServerPort,
        service: 'ExtensionServerService',
        success: false,
        error: errorMessage(err).substring(0, 100),
      });
    }

    const mainCsrf = info.csrfTokens[0] || '';
    for (const port of info.actualPorts.filter((p) => p !== info.extensionServerPort)) {
      try {
        const probeRes = await makeConnectRpcCallOnPort(
          port,
          mainCsrf,
          info.certPath,
          '/exa.language_server_pb.LanguageServerService/GetAvailableCascadePlugins',
          '{}',
        );
        tests.push({
          port,
          service: 'LanguageServerService',
          success: true,
          sample: probeRes && typeof probeRes === 'object' ? Object.keys(probeRes).join(',') : 'string',
        });
      } catch (err) {
        tests.push({
          port,
          service: 'LanguageServerService',
          success: false,
          error: errorMessage(err).substring(0, 100),
        });
      }
    }
    result.sidecar.connectTests = tests;
  }

  sendJson(res, 200, result);
}

async function probeSidecar(ctx: DebugBridgeContext): Promise<void> {
  ctx.outputChannel?.show?.();
  log(ctx, '─── Probing Sidecar ───');
  const info = await discoverSidecar(ctx);
  if (!info) {
    log(ctx, '❌ Sidecar not found');
    return;
  }
  log(ctx, `PID: ${info.pid}`);
  log(ctx, `Ports: ${info.actualPorts.join(', ')}`);
  log(ctx, `Tokens: ${info.csrfTokens.map((t) => `${t.substring(0, 8)}...`).join(', ')}`);
  log(ctx, `Cert: ${info.certPath || 'not found'}`);

  const testPath = '/exa.extension_server.ExtensionServer/GetAvailableCascadePlugins';
  for (const port of info.actualPorts) {
    for (const csrf of info.csrfTokens) {
      try {
        const res = await makeConnectRpcCallOnPort(port, csrf, info.certPath, testPath, '{}');
        log(ctx, `✅ port=${port} token=${csrf.substring(0, 8)}... → ${JSON.stringify(res).substring(0, 200)}`);
      } catch (err) {
        log(ctx, `❌ port=${port} token=${csrf.substring(0, 8)}... → ${errorMessage(err)}`);
      }
    }
  }
}

async function diagnoseModels(ctx: DebugBridgeContext): Promise<void> {
  ctx.outputChannel?.show?.();

  log(ctx, '─── AG Local Bridge Models ───');
  const visible = Object.entries(MODEL_MAP).filter(([, m]) => !m.hidden);
  if (visible.length === 0) {
    log(ctx, '⚠️ No models configured in MODEL_MAP');
  } else {
    log(ctx, `  ${visible.length} model(s) available:`);
    for (const [id, m] of visible) {
      log(ctx, `  ✅ ${id}  →  enum=${m.value}  "${m.name}"  (${m.owned_by}, ctx=${m.limit.context}, out=${m.limit.output})`);
    }
    log(ctx, `  Default: ${DEFAULT_MODEL_KEY}`);
  }

  log(ctx, '─── Sidecar Status ───');
  const info = await discoverSidecar(ctx);
  if (!info) {
    log(ctx, '  ❌ Sidecar not found');
    return;
  }
  log(ctx, `  PID: ${info.pid}`);
  log(ctx, `  Ports: ${info.actualPorts.join(', ')}`);
  log(ctx, `  Cert: ${info.certPath ? 'yes' : 'no'}`);
  const lsPorts = info.actualPorts.filter((p) => p !== info.extensionServerPort);
  let connected = false;
  for (const port of lsPorts) {
    try {
      await makeH2JsonCall(port, info.csrfTokens[0] || '', info.certPath, 'GetStatus', {});
      log(ctx, `  ✅ LS port ${port} — connected`);
      connected = true;
      break;
    } catch (err) {
      log(ctx, `  ❌ LS port ${port} — ${errorMessage(err).substring(0, 60)}`);
    }
  }
  if (connected) {
    log(ctx, '  → Models above should work via POST /v1/chat/completions');
  } else {
    log(ctx, '  ⚠️ No reachable LS port — sidecar calls will fail');
  }
}

async function diagnoseCommands(ctx: DebugBridgeContext): Promise<void> {
  ctx.outputChannel?.show?.();
  log(ctx, '─── Antigravity Commands ───');
  const all = await vscode.commands.getCommands(true);
  all
    .filter(
      (c) =>
        c.toLowerCase().includes('antigravity') ||
        c.toLowerCase().includes('jetski') ||
        c.toLowerCase().includes('cascade'),
    )
    .forEach((c) => log(ctx, `  ${c}`));
}

async function showStatus(ctx: DebugBridgeContext): Promise<void> {
  ctx.outputChannel?.show?.();
  const config = vscode.workspace.getConfiguration('agLocalBridge');
  const port = config.get('port', 11435);
  const info = await discoverSidecar(ctx);

  log(ctx, '─── AG Local Bridge Status ───');
  log(ctx, `  Server: ${ctx.server ? `✅ http://localhost:${port}` : '❌ Stopped'}`);
  log(ctx, `  Sidecar: ${info ? `✅ port ${info.extensionServerPort}` : '❌ Not found'}`);
}

export { handleDebug, probeSidecar, diagnoseModels, diagnoseCommands, showStatus };
