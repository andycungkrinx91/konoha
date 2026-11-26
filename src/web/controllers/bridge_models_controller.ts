import type { ServerResponse } from 'node:http';

const dbBridges = require('../../db_bridges');
const {
  sendSafeError,
  sendJson,
  validateBridgeTargetUrl,
  discoverClientModels
} = require('./common');
const { probeOpenAiCompatibleEndpoint } = require('../../provider_sources');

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
  on: (event: 'data' | 'end', listener: (chunk?: unknown) => void) => void;
}
interface HttpRequestLike {
  on: (event: 'error', listener: () => void) => void;
  setTimeout: (ms: number, listener: () => void) => void;
  destroy: () => void;
}
interface HttpModuleLike {
  get: (
    url: string,
    options: { headers: Record<string, string> },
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
    const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname.toLowerCase());
    if (key && (parsed.protocol === 'https:' || isLoopback)) {
      headers['Authorization'] = `Bearer ${key}`;
    }
    return new Promise((resolve) => {
      const reqMod = mod.get(url, { headers }, (r: HttpResponseLike) => {
        let d = '';
        r.on('data', (c) => d += String(c ?? ''));
        r.on('end', () => resolve(_parseBridgeModelsResponse(d, bridge.name)));
      });
      reqMod.on('error', () => resolve({ bridge: bridge.name, data: [] }));
      reqMod.setTimeout(5000, () => { reqMod.destroy(); resolve({ bridge: bridge.name, data: [] }); });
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
    const nineRouter = require('../../nine_router');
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
      const nineRouter = require('../../nine_router');
      return sendJson(res, 200, await nineRouter.get9RouterStatus());
    } catch (err) {
      return sendSafeError(res, err, 'bridge_models_controller#fail');
    }
  }

  try {
    const bridges = dbBridges.listBridges();
    const enabledBridges = bridges.filter((b: BridgeTargetRecord) => b.enabled && (b.target_url || b.targetUrl));
    const nineRouter = require('../../nine_router');
    const [results, nineRouterModels, nineRouterStatus, sources] = await Promise.all([
      Promise.all(enabledBridges.map(_fetchBridgeModels)),
      nineRouter.discover9RouterModels(),
      nineRouter.get9RouterStatus(),
      _probeCompatibleSources(nineRouter).catch((probeErr) => {
        process.stderr.write(`[bridge_models_controller] probe failed: ${probeErr instanceof Error ? probeErr.message : String(probeErr)}\n`);
        return [];
      })
    ]);
    const models = [];
    for (const resItem of results) {
      for (const m of resItem.data) {
        models.push({ id: `${resItem.bridge}-${m.id}`, model_name: m.id, bridge: resItem.bridge, owned_by: m.owned_by || resItem.bridge, source: 'bridge' });
      }
    }
    for (const cm of discoverClientModels()) models.push(cm);
    for (const nm of nineRouterModels) models.push(nm);
    const allSources = [_format9RouterSource(nineRouterStatus), ...sources];
    return sendJson(res, 200, { models, total: models.length, nine_router: nineRouterStatus, sources: allSources });
  } catch (err) {
    return sendSafeError(res, err, 'bridge_models_controller#fail');
  }
}

export { handleBridgesModels, _fetchBridgeModels, _collectBridgeSources };
