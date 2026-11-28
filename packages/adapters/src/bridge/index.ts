/**
 * @konoha/adapters/bridge — Localhost OpenAI/Anthropic/Gemini LLM bridge HTTP server, gateway, and sidecar adapters.
 */

import * as cacheCapability from './cache_capability.js';
import * as context from './context.js';
import * as gateway from './gateway.js';
import * as gatewayAdapters from './gateway_adapters.js';
import * as gatewayGeminiAdapter from './gateway_gemini_adapter.js';
import * as gatewayRouter from './gateway_router.js';
import * as images from './images.js';
import * as manager from './manager.js';
import * as models from './models.js';
import * as prefixStability from './prefix_stability.js';
const requestBudget = require('./request_budget.js') as typeof import('./request_budget.js');
import * as requestRetry from './request_retry.js';
import * as sanitize from './sanitize.js';
import * as server from './server.js';
import * as streamUsage from './stream_usage.js';
import * as toolPayload from './tool_payload.js';
import * as utils from './utils.js';
import * as vscodeMock from './vscode-mock.js';
import * as webContent from './web_content.js';
import * as workspace from './workspace.js';
import * as handlers from './handlers/index.js';
import * as sidecar from './sidecar/index.js';

export {
  cacheCapability,
  context,
  gateway,
  gatewayAdapters,
  gatewayGeminiAdapter,
  gatewayRouter,
  images,
  manager,
  models,
  prefixStability,
  requestBudget,
  requestRetry,
  sanitize,
  server,
  streamUsage,
  toolPayload,
  utils,
  vscodeMock,
  webContent,
  workspace,
  handlers,
  sidecar
};

export const { startServer, stopServer, isLocalhostOrigin } = server;
export const { startGateway, stopGateway, handleChatCompletions } = gateway;
export const { createContext } = context;
export const { detectCacheCapability, applyAnthropicCacheHint } = cacheCapability;
