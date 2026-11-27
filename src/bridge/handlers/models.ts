import type { ModelDefinition } from '../models';
import * as models from '../models';
import type { BridgeUiContext } from '../utils';
import { JsonResponseLike, log, redactPayloadKeys, sendJson } from '../utils';
import networkGuard = require('../../network_guard');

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
    const reloaded = require('../models');
    if (reloaded && reloaded.MODEL_MAP) {
      return reloaded.MODEL_MAP;
    }
  } catch (_) {
    // Fall back to statically imported MODEL_MAP
  }
  return models.MODEL_MAP;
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

const MAX_MODELS_RESPONSE_BYTES = 2 * 1024 * 1024;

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
  let isLoopbackTarget = false;
  try {
    isLoopbackTarget = networkGuard.isLoopbackHost(new URL(requestUrl).hostname);
  } catch { /* validateSafeHttpUrl handles malformed URLs below */ }
  const urlCheck = networkGuard.validateSafeHttpUrl(requestUrl, {
    allowPrivate: process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS === '1' || isLoopbackTarget,
    errorPrefix: '[models] '
  });
  if (!urlCheck.ok) {
    log(ctx, `⚠️ Blocked unsafe OpenAI models URL: ${urlCheck.reason}`, true);
    sendJson(res, 200, { object: 'list', data: [] });
    return;
  }

  const headers = resolveAuthHeader(bridgeConfig, req);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);

  try {
    const safeUrlSummary = urlCheck.parsed ? `${urlCheck.parsed.origin}${urlCheck.parsed.pathname}` : '[invalid-url]';
    log(ctx, `📡 Fetching OpenAI models from: ${safeUrlSummary}`);
    const response = await fetch(requestUrl, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!response.ok) {
      throw new Error(`Upstream returned HTTP ${response.status}`);
    }

    const contentLen = Number(response.headers?.get?.('content-length') || '0');
    if (Number.isFinite(contentLen) && contentLen > MAX_MODELS_RESPONSE_BYTES) {
      throw new Error(`Models response too large (${contentLen} bytes)`);
    }

    const rawText = typeof response.text === 'function'
      ? await response.text()
      : JSON.stringify(await response.json());
    if (Buffer.byteLength(rawText, 'utf8') > MAX_MODELS_RESPONSE_BYTES) {
      throw new Error(`Models response exceeded ${MAX_MODELS_RESPONSE_BYTES} bytes limit`);
    }
    const json = JSON.parse(rawText) as { data?: unknown } | null;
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
  log(ctx, `DEBUG handleModels: bridgeConfig = ${JSON.stringify(redactPayloadKeys(bridgeConfig))}`);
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
