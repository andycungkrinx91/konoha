import type { ServerResponse } from 'node:http';

const { dbBridges } = require('@konoha/kernel');
const {
  sendSafeError,
  sendJson,
  validateBridgeTargetUrl,
  createSsrfSafeLookup,
  isLoopbackHost,
  allowsPrivateBridgeTargets,
  discoverClientModels
} = require('./common');
const { providerSources: { probeOpenAiCompatibleEndpoint } } = require('@konoha/kernel');
const { loadOptionalHostModule } = require('../../../host_bridges');

const MAX_BRIDGE_MODELS_BYTES = 2 * 1024 * 1024;

interface BridgeTargetRecord {
  name: string;
  target_url?: string;
  targetUrl?: string;
  port?: number | string;
  api_key?: string;
  apiKey?: string;
  [key: string]: unknown;
}
interface HttpResponseLike {
  on: (event: 'data' | 'end' | 'error' | 'aborted' | 'close', listener: (chunk?: unknown) => void) => void;
  destroy?: () => void;
}
interface HttpRequestLike {
  on: (event: 'error', listener: () => void) => void;
  setTimeout: (ms: number, listener: () => void) => void;
  destroy: () => void;
}
interface HttpModuleLike {
  get: (
    url: string,
    options: { headers: Record<string, string>; lookup?: unknown },
    onResponse: (res: HttpResponseLike) => void
  ) => HttpRequestLike;
}

function _parseBridgeModelsResponse(d: string, bridgeName: string): { bridge: string; data: unknown[] } {
  try {
    const parsedData = JSON.parse(d);
    return { bridge: bridgeName, data: Array.isArray(parsedData?.data) ? parsedData.data : [] };
  } catch {
    return { bridge: bridgeName, data: [] };
  }
}

function _collectBridgeModelResponse(
  r: HttpResponseLike,
  bridgeName: string,
  state: { isSettled: () => boolean; done: (res: { bridge: string; data: unknown[] }) => void }
): void {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let ended = false;
  const fail = (): void => state.done({ bridge: bridgeName, data: [] });
  r.on('data', (c) => {
    if (state.isSettled()) return;
    const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c ?? ''));
    totalBytes += buf.length;
    if (totalBytes > MAX_BRIDGE_MODELS_BYTES) {
      if (typeof r.destroy === 'function') r.destroy();
      fail();
      return;
    }
    chunks.push(buf);
  });
  r.on('error', fail);
  r.on('aborted', fail);
  r.on('end', () => {
    ended = true;
    state.done(_parseBridgeModelsResponse(Buffer.concat(chunks).toString('utf8'), bridgeName));
  });
  r.on('close', () => { if (!ended) fail(); });
}

function _fetchBridgeModels(bridge: BridgeTargetRecord): Promise<{ bridge: string; data: unknown[] }> {
  let targetPath = bridge.target_url || bridge.targetUrl || `http://127.0.0.1:${bridge.port}`;
  if (targetPath.endsWith('/chat/completions')) targetPath = targetPath.replace('/chat/completions', '/models');
  if (!targetPath.endsWith('/models')) {
    if (targetPath.endsWith('/')) targetPath = targetPath.slice(0, -1);
    targetPath = targetPath.endsWith('/v1') ? targetPath + '/models' : targetPath + '/v1/models';
  }
  const check = validateBridgeTargetUrl(targetPath);
  if (!check.ok) return Promise.resolve({ bridge: bridge.name, data: [] });
  try {
    const parsed = check.parsed;
    const mod = (parsed.protocol === 'https:' ? require('https') : require('http')) as HttpModuleLike;
    const url = `${parsed.protocol}//${parsed.host}${parsed.pathname}${parsed.search}`;
    const headers: Record<string, string> = {};
    const key = bridge.api_key || bridge.apiKey;
    if (key && (parsed.protocol === 'https:' || isLoopbackHost(parsed.hostname))) {
      headers['Authorization'] = `Bearer ${key}`;
    }
    const lookup = createSsrfSafeLookup({ allowPrivate: allowsPrivateBridgeTargets() });
    return new Promise((resolve) => {
      let settled = false;
      const done = (result: { bridge: string; data: unknown[] }): void => {
        if (settled) return;
        settled = true;
        resolve(result);
      };
      const reqMod = mod.get(url, { headers, lookup }, (r: HttpResponseLike) =>
        _collectBridgeModelResponse(r, bridge.name, { isSettled: () => settled, done })
      );
      reqMod.on('error', () => done({ bridge: bridge.name, data: [] }));
      reqMod.setTimeout(5000, () => { reqMod.destroy(); done({ bridge: bridge.name, data: [] }); });
    });
  } catch {
    return Promise.resolve({ bridge: bridge.name, data: [] });
  }
}

function _format9RouterSource(routerStatus: Record<string, unknown>): Record<string, unknown> {
  return {
    id: '9router',
    label: '9router',
    provider: '9router',
    installed: routerStatus.installed,
    running: routerStatus.running,
    base_url: routerStatus.base_url,
    model_count: routerStatus.model_count,
    has_credentials: false
  };
}

async function _probeCompatibleSources(
  nineRouter: {
    COMPATIBLE_SOURCES: Array<{ id?: string; label?: string; provider?: string; port: number; host: string }>;
  }
): Promise<unknown[]> {
  return Promise.all(nineRouter.COMPATIBLE_SOURCES.map(async (candidate) => {
    const probe = await probeOpenAiCompatibleEndpoint(candidate.port, candidate.host);
    return {
      id: candidate.id,
      label: candidate.label,
      provider: candidate.provider,
      installed: probe.ok,
      running: probe.ok,
      base_url: `http://${candidate.host}:${candidate.port}/v1`,
      model_count: probe.ok ? probe.data.length : 0,
      has_credentials: false
    };
  }));
}

async function _collectBridgeSources(cachedRouterStatus = null) {
  try {
    const { requireHostModule } = require('../../../host_bridges.js');
    const nineRouter = requireHostModule('nine_router');
    const [routerStatus, compatibleSources] = await Promise.all([
      cachedRouterStatus ? Promise.resolve(cachedRouterStatus) : nineRouter.get9RouterStatus(),
      _probeCompatibleSources(nineRouter)
    ]);
    return [_format9RouterSource(routerStatus), ...compatibleSources];
  } catch (_) {
    return [];
  }
}

async function handleBridgesModels(res: ServerResponse, pathname: string): Promise<boolean> {
  if (pathname === '/api/v1/9router/status' || pathname === '/api/v1/router/status') {
    try {
      const { requireHostModule } = require('../../../host_bridges.js');
    const nineRouter = requireHostModule('nine_router');
      return sendJson(res, 200, await nineRouter.get9RouterStatus());
    } catch (err) {
      return sendSafeError(res, err, 'bridge_models_controller#fail');
    }
  }

  try {
    const bridges = dbBridges.listBridges();
    const enabledBridges = bridges.filter((b: BridgeTargetRecord) => b.enabled && (b.target_url || b.targetUrl));
    const { requireHostModule } = require('../../../host_bridges.js');
    const nineRouter = requireHostModule('nine_router');
    const [results, nineRouterModels, nineRouterStatus, sources] = await Promise.all([
      Promise.all(enabledBridges.map(_fetchBridgeModels)),
      nineRouter.discover9RouterModels(),
      nineRouter.get9RouterStatus(),
      _probeCompatibleSources(nineRouter).catch((probeErr) => {
        process.stderr.write(`[bridge_models_controller] probe failed: ${probeErr instanceof Error ? probeErr.message : String(probeErr)}\n`);
        return [];
      })
    ]);
    const toRecord = (raw: unknown): Record<string, unknown> | null =>
      (raw && typeof raw === 'object' ? Object(raw) : null);
    const models: Array<Record<string, unknown>> = [];
    const seenIds = new Set<string>();
    const nineRouterList: Record<string, unknown>[] = (Array.isArray(nineRouterModels) ? nineRouterModels : [])
      .map(toRecord)
      .filter((m): m is Record<string, unknown> => m !== null);
    const nineRouterIdSet = new Set<string>(
      nineRouterList.map((m) => String(m.id || '')).filter(Boolean)
    );
    const hasLiveNineRouter = nineRouterList.length > 0;
    const isRouterModel = (m: Record<string, unknown>): boolean => {
      const bridge = String(m.bridge || '');
      const ownedBy = String(m.owned_by || '');
      const source = String(m.source || '');
      return bridge === '9router' || ownedBy === '9router' || source === '9router' || source === 'client:9router';
    };
    const pushUnique = (entry: Record<string, unknown>): void => {
      const id = String(entry.id || '');
      if (!id || seenIds.has(id)) return;
      seenIds.add(id);
      models.push(entry);
    };
    for (const resItem of results) {
      for (const m of resItem.data) {
        pushUnique({ id: `${resItem.bridge}-${m.id}`, model_name: m.id, bridge: resItem.bridge, owned_by: m.owned_by || resItem.bridge, source: 'bridge' });
      }
    }
    const clientEntries = (discoverClientModels() as unknown[]).map(toRecord).filter((m): m is Record<string, unknown> => m !== null);
    if (!clientEntries.some((m) => m.source === 'client:antigravity')) {
      const targetsMod = loadOptionalHostModule('mcp/three_asset/client_agent_targets') as {
        discoverAntigravityAcpModelsAsync?: () => Promise<unknown[]>;
      } | null;
      if (targetsMod?.discoverAntigravityAcpModelsAsync) {
        const acpModels = (await targetsMod.discoverAntigravityAcpModelsAsync()).map(toRecord).filter((m): m is Record<string, unknown> => m !== null);
        clientEntries.push(...acpModels);
      }
    }
    for (const rec of clientEntries) {
      const id = String(rec.id || '');
      if (hasLiveNineRouter && rec.source === 'client:omp' && isRouterModel(rec)) continue;
      if (hasLiveNineRouter && rec.source === 'client:konoha-agents' && nineRouterIdSet.has(id)) continue;
      pushUnique(rec);
    }
    for (const nm of nineRouterList) pushUnique(nm);
    const allSources = [_format9RouterSource(nineRouterStatus), ...sources];
    return sendJson(res, 200, { models, total: models.length, nine_router: nineRouterStatus, sources: allSources });
  } catch (err) {
    return sendSafeError(res, err, 'bridge_models_controller#fail');
  }
}

export { handleBridgesModels, _fetchBridgeModels, _collectBridgeSources };
