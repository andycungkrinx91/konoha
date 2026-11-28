'use strict';

/**
 * Phase 5 extracted @konoha/adapters module manifest for test_monorepo_layer_packages.
 */
function buildPhase5AdaptersSpecs(adaptersDist) {
  const t = (srcRel, nsKey, expectedKeys, extra = {}) => ({
    srcRel,
    pkgName: '@konoha/adapters',
    pkgDist: adaptersDist,
    pkgSelect: (pkg) => pkg.telegram[nsKey],
    expectedKeys,
    strictIdentity: true,
    ...extra
  });

  const b = (srcRel, selector, expectedKeys, extra = {}) => ({
    srcRel,
    pkgName: '@konoha/adapters',
    pkgDist: adaptersDist,
    pkgSelect: selector,
    expectedKeys,
    strictIdentity: true,
    ...extra
  });

  return [
    // Phase 5-1: Telegram adapter modules (7)
    t('telegram/config', 'config', [
      'getTelegramConfig', 'recordLastNotified', 'saveTelegramConfig', 'setTelegramEnabled'
    ]),
    t('telegram/notifier', 'notifier', [
      'answerCallbackQuery', 'editMessageText', 'escapeHtml', 'formatTaskReport',
      'isRecentlyNotified', 'notifyKageReviewPassed', 'recordNotificationSent',
      'sendInteractiveApproval', 'sendTaskCompletedNotification', 'sendTelegramMessage',
      'sendTestPing'
    ]),
    t('telegram/poller_gates', 'pollerGates', [
      'applyTaskVerdict', 'isGatedWorkflowTask', 'tryApplyWorkflowGateVerdict'
    ]),
    t('telegram/poller_sessions', 'pollerSessions', [
      'escapeHtml', 'handleSessionCommand'
    ]),
    t('telegram/poller', 'poller', [
      'handleCallbackQuery', 'handleMessage', 'isPollerRunning', 'pollOnce',
      'startPoller', 'stopPoller'
    ]),
    t('telegram/session_commands', 'sessionCommands', [
      'createSession', 'deleteSession', 'formatSessionList'
    ]),
    t('telegram/session_manager', 'sessionManager', [
      'CANONICAL_CLIENT_MAP', 'CLIENT_DISPLAY_NAMES', 'createSession',
      'deleteSession', 'ensureTable', 'formatSessionList', 'formatTimeAgo',
      'getActiveSessions', 'getTargetSession', 'isRealWorkspace', 'isSessionAlive',
      'ompSessionKey', 'setTargetSession', 'touchCurrentSession'
    ]),

    // Phase 5-2: Bridge adapter modules (32)
    b('bridge/cache_capability', (p) => p.bridge.cacheCapability, [
      'Anthropic', 'applyAnthropicCacheHint', 'buildAnthropicBetaHeader',
      'detectCacheCapability', 'extractCachedTokens', 'normalizeHost'
    ]),
    b('bridge/context', (p) => p.bridge.context, ['createContext']),
    b('bridge/gateway', (p) => p.bridge.gateway, [
      'anthropicMessagesToOpenAi', 'anthropicToolsToOpenAi', 'extractAnthropicSystemText',
      'getGatewayServer', 'handleAnthropicMessages', 'handleChatCompletions',
      'handleGeminiRequest', 'handleGetModels', 'openAIResponseToAnthropic',
      'pipeWithModelRewrite', 'resolveBridgeAndModel', 'startGateway', 'stopGateway'
    ]),
    b('bridge/gateway_adapters', (p) => p.bridge.gatewayAdapters, [
      'USAGE_UNAVAILABLE_MESSAGE', 'anthropicMessagesToOpenAi', 'anthropicToolsToOpenAi',
      'anthropicUsageWire', 'buildAnthropicUsage', 'buildOpenAiPayloadFromAnthropic',
      'completeAnthropicUsage', 'extractAnthropicSystemText', 'handleAnthropicMessages',
      'handleGeminiRequest', 'openAIResponseToAnthropic', 'sendAnthropicErrorResponse',
      'supportsStreamUsage'
    ]),
    b('bridge/gateway_gemini_adapter', (p) => p.bridge.gatewayGeminiAdapter, ['handleGeminiRequest']),
    b('bridge/gateway_router', (p) => p.bridge.gatewayRouter, [
      'CACHE_TTL_MS', 'STREAM_INACTIVITY_MS', 'STREAM_TIMEOUT_MS', 'bridgeModelsCache',
      'getBridgeModels', 'httpAgent', 'pipeWithModelRewrite', 'populateBridgeModels',
      'readBody', 'resolveBridgeAndModel', 'sanitizeForwardHeaders', 'sendJson'
    ]),
    b('bridge/images', (p) => p.bridge.images, ['extractAllImages', 'extractImages', 'extractText', 'fetchImageAsBase64']),
    b('bridge/manager', (p) => p.bridge.manager, [
      'GATEWAY_PORT', 'PORT_BASE', '_bridgeProcesses', 'deleteBridge', 'fetchGatewayModels',
      'initFromDb', 'isBridgeRunning', 'isGatewayRunning', 'listBridges', 'setEnabled',
      'startBridge', 'startGateway', 'stopAllBridges', 'stopBridge', 'stopGateway', 'upsertBridge'
    ]),
    b('bridge/models', (p) => p.bridge.models, ['DEFAULT_MODEL_KEY', 'MODEL_MAP', 'resolveModel']),
    b('bridge/prefix_stability', (p) => p.bridge.prefixStability, [
      'findVolatileSegments', 'fingerprintPrefix', 'sortToolsStable', 'stableStringify', 'summarizePrefixReuse'
    ]),
    b('bridge/request_budget', (p) => p.bridge.requestBudget, [
      'LIMITS', 'clampMaxTokens', 'compactConversationHistory', 'createSessionBudget',
      'estimateTokens', 'validateRequestBudget'
    ]),
    b('bridge/request_retry', (p) => p.bridge.requestRetry, [
      'BASE_BACKOFF_MS', 'DEFAULT_MAX_RETRY_BUDGET_MS', 'DEFAULT_REQUEST_TIMEOUT_MS',
      'INDETERMINATE_TRANSPORT_CODES', 'MAX_ATTEMPTS', 'MAX_BACKOFF_MS', 'RETRYABLE_HTTP_STATUSES',
      'RETRYABLE_TRANSPORT_CODES', 'buildExhaustedError', 'capabilityReport', 'classifyRetryDecision',
      'computeBackoffDelay', 'computeRetryDelay', 'extractUpstreamMessage', 'forwardWithRetry',
      'hasFlushed', 'isRetryableStatus', 'isTransportRetryable', 'parseRetryAfterHeader',
      'readUpstreamBody', 'retryBudgets'
    ]),
    b('bridge/sanitize', (p) => p.bridge.sanitize, [
      'compressContext', 'fixMissingToolResponses', 'sanitizeMessagesNames', 'sanitizeRequest', 'sanitizeTools'
    ]),
    b('bridge/server', (p) => p.bridge.server, ['isLocalhostOrigin', 'startServer', 'stopServer']),
    b('bridge/stream_usage', (p) => p.bridge.streamUsage, [
      'DEFAULT_STREAM_USAGE_PROVIDERS', 'providerAllowlist', 'supportsStreamUsage'
    ]),
    b('bridge/tool_payload', (p) => p.bridge.toolPayload, [
      'DEFAULT_MAX_TOOL_OUTPUT_CHARS', 'capToolOutputs', 'compactJsonOutput',
      'dedupeToolDefinitions', 'measurePayload', 'resolveMaxToolOutputChars', 'truncateWithMarker'
    ]),
    b('bridge/utils', (p) => p.bridge.utils, [
      'buildCompletion', 'buildStreamChunk', 'extractProviderError', 'log', 'parseRetryAfter',
      'readBody', 'redactPayloadKeys', 'redactSecrets', 'sendJson', 'setupStreamResponse',
      'updateStatusBar', 'verboseLog'
    ]),
    b('bridge/vscode-mock', (p) => p.bridge.vscodeMock, [
      'StatusBarAlignment', 'ThemeColor', 'commands', 'extensions', 'window', 'workspace'
    ]),
    b('bridge/web_content', (p) => p.bridge.webContent, [
      'MIN_HTML_LENGTH', 'MIN_TAG_COUNT', 'compressWebOutput', 'decodeEntities', 'htmlToText', 'looksLikeHtml'
    ]),
    b('bridge/workspace', (p) => p.bridge.workspace, ['resolveWorkspace']),
    b('bridge/handlers/anthropic', (p) => p.bridge.handlers.anthropic, [
      'handleAnthropicMessages', 'handleAnthropicToOpenAi', 'handleCountTokens'
    ]),
    b('bridge/handlers/anthropic_format', (p) => p.bridge.handlers.anthropicFormat, [
      'anthropicMessagesToOpenAi', 'anthropicToolsToOpenAi', 'buildAnthropicMessage', 'extractAnthropicText'
    ]),
    b('bridge/handlers/debug', (p) => p.bridge.handlers.debug, [
      'diagnoseCommands', 'diagnoseModels', 'handleDebug', 'probeSidecar', 'showStatus'
    ]),
    b('bridge/handlers/gemini', (p) => p.bridge.handlers.gemini, [
      'handleGeminiGenerateContent', 'handleGeminiToOpenAi', 'parseGeminiPath'
    ]),
    b('bridge/handlers/models', (p) => p.bridge.handlers.models, ['handleModels']),
    b('bridge/handlers/openai', (p) => p.bridge.handlers.openai, [
      'buildStreamRequestBody', 'handleChatCompletions', 'handleOpenAiDirect'
    ]),
    b('bridge/handlers/proxy', (p) => p.bridge.handlers.proxy, ['handleProxy']),
    b('bridge/sidecar/cascade', (p) => p.bridge.sidecar.cascade, ['callSidecarChat', 'getConversationKey']),
    b('bridge/sidecar/discovery', (p) => p.bridge.sidecar.discovery, [
      'SIDECAR_BINARY_NAMES', 'discoverSidecar', 'encodeWorkspaceId', 'getPlatformStrategy', 'isAntigravitySessionLive'
    ]),
    b('bridge/sidecar/proto', (p) => p.bridge.sidecar.proto, [
      'create', 'decodeProto', 'encodeProto', 'fromBinary', 'getRegistry', 'getSchema', 'toBinary'
    ]),
    b('bridge/sidecar/raw', (p) => p.bridge.sidecar.raw, ['callRawInference', 'formatMessagesAsPrompt', 'parseToolCalls']),
    b('bridge/sidecar/rpc', (p) => p.bridge.sidecar.rpc, [
      'makeConnectRpcCallOnPort', 'makeH2JsonCall', 'makeH2ProtoCall', 'makeH2ProtoStreamingCall', 'makeH2StreamingCall'
    ])
  ];
}

module.exports = { buildPhase5AdaptersSpecs };
