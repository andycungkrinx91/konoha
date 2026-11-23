import { MODEL_MAP as staticModelMap, ModelDefinition } from '../models';
import { BridgeUiContext, JsonResponseLike, log, sendJson } from '../utils';

export interface BridgeModelsConfig {
  provider?: string;
  targetUrl?: string;
  apiKey?: string;
}

export interface ModelsHandlerContext extends BridgeUiContext {
  bridgeConfig?: BridgeModelsConfig | null;
}

export interface ModelsRequestLike {
  headers: Record<string, string | string[] | undefined>;
}

function getModelMap(): Readonly<Record<string, ModelDefinition>> {
  try {
    const modelsPath = require.resolve('../models');
    delete require.cache[modelsPath];
    return (require('../models') as typeof import('../models')).MODEL_MAP;
  } catch {
    return staticModelMap;
  }
}

function resolveModelsUrl(targetUrl: string): string {
  let requestUrl = targetUrl;
  if (requestUrl.endsWith('/chat/completions')) {
    requestUrl = requestUrl.replace('/chat/completions', '/models');
  }
  if (!requestUrl.endsWith('/models')) {
    if (requestUrl.endsWith('/')) {
      requestUrl = requestUrl.slice(0, -1);
    }
    requestUrl = requestUrl.endsWith('/v1')
      ? `${requestUrl}/models`
      : `${requestUrl}/v1/models`;
  }
  return requestUrl;
}

function resolveAuthHeader(
  bridgeConfig: BridgeModelsConfig,
  req: ModelsRequestLike
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (bridgeConfig.apiKey) {
    headers['Authorization'] = `Bearer ${bridgeConfig.apiKey}`;
    return headers;
  }
  const incomingAuth = req && req.headers ? req.headers['authorization'] : undefined;
  if (typeof incomingAuth === 'string' && incomingAuth) {
    headers['Authorization'] = incomingAuth;
  } else if (Array.isArray(incomingAuth) && incomingAuth.length > 0) {
    headers['Authorization'] = incomingAuth.join(', ');
  }
  return headers;
}

async function handleOpenAiModels(
  ctx: ModelsHandlerContext,
  bridgeConfig: BridgeModelsConfig,
  req: ModelsRequestLike,
  res: JsonResponseLike
): Promise<void> {
  const targetUrl = bridgeConfig.targetUrl || '';
  if (!targetUrl) {
    sendJson(res, 200, { object: 'list', data: [] });
    return;
  }

  const requestUrl = resolveModelsUrl(targetUrl);
  const headers = resolveAuthHeader(bridgeConfig, req);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);

  try {
    log(ctx, `📡 Fetching OpenAI models from: ${requestUrl}`);
    const response = await fetch(requestUrl, {
      method: 'GET',
      headers,
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!response.ok) {
      throw new Error(`Upstream returned HTTP ${response.status}`);
    }

    const json = (await response.json()) as { data?: unknown } | null;
    if (json && Array.isArray(json.data)) {
      sendJson(res, 200, json);
      return;
    }
    sendJson(res, 200, { object: 'list', data: [] });
  } catch (err) {
    clearTimeout(timer);
    const msg = err instanceof Error ? err.message : String(err);
    log(ctx, `⚠️ Failed to fetch models from custom provider: ${msg}`, true);
    sendJson(res, 200, { object: 'list', data: [] });
  }
}

// GET /v1/models
async function handleModels(
  ctx: ModelsHandlerContext,
  req: ModelsRequestLike,
  res: JsonResponseLike
): Promise<void> {
  const bridgeConfig: BridgeModelsConfig = ctx.bridgeConfig || {};
  log(ctx, `DEBUG handleModels: bridgeConfig = ${JSON.stringify(bridgeConfig)}`);
  if (bridgeConfig.provider === 'openai' || bridgeConfig.provider === 'openai-compatible') {
    await handleOpenAiModels(ctx, bridgeConfig, req, res);
    return;
  }

  const modelMap = getModelMap();
  const models: Record<string, {
    name: string;
    modalities: ModelDefinition['modalities'];
    limit: ModelDefinition['limit'];
  }> = {};
  const data = Object.entries(modelMap)
    .filter(([, m]) => !m.hidden)
    .map(([id, m]) => {
      models[id] = {
        name: m.name,
        modalities: m.modalities || { input: ['text', 'image'], output: ['text'] },
        limit: m.limit || { context: 1048576, output: 65536 },
      };
      return {
        id,
        object: 'model',
        created: 1700000000,
        owned_by: m.owned_by,
      };
    });

  sendJson(res, 200, {
    models,
    object: 'list',
    data,
  });
}

export { handleModels };
