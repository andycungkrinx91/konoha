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
    ]),

    // Phase 5-3: HTTP adapter modules (25)
    b('web_server', (p) => p.http.webServer, [
      'createWebServer', 'generateSessionToken', 'getDistDir', 'handleWebServerRequest',
      'persistSessionToken', 'startWebServer'
    ]),
    b('web/activity_sse_watcher', (p) => p.http.web.activitySseWatcher, [
      'createActivitySseWatcher'
    ]),
    b('web/static_files', (p) => p.http.web.staticFiles, [
      'MIME_TYPES', 'WEB_UI_DIR', 'getDistDir', 'serveAssetFile', 'serveDistFile'
    ]),
    b('web/ui_security_headers', (p) => p.http.web.uiSecurityHeaders, [
      'UI_SECURITY_HEADERS', 'applyUiSecurityHeaders'
    ]),
    b('web/controllers/activity_controller', (p) => p.http.web.controllers.activityController, [
      'getLiveActivitySnapshot', 'handleActivityRoutes', 'normalizeExecutionStatus'
    ]),
    b('web/controllers/activity_helpers', (p) => p.http.web.controllers.activityHelpers, [
      'AGENT_ROLE_LABELS', 'CLIENT_DEFINITIONS', 'createGraphHelpers', 'loadCanonicalAgents',
      'normalizeAgentId', 'normalizeClientId', 'normalizeExecutionStatus', 'parseTimestampMs'
    ]),
    b('web/controllers/activity_telemetry', (p) => p.http.web.controllers.activityTelemetry, [
      'buildCompactSseAgents', 'collectHandoffTelemetry', 'collectServerTelemetry',
      'deriveOperationsSummary', 'overlaySdlcHarnessStates', 'resolveNinjaSquad',
      'startServerTelemetryMonitor', 'stopServerTelemetryMonitor'
    ]),
    b('web/controllers/auth_controller', (p) => p.http.web.controllers.authController, [
      'handleAuthRoutes'
    ]),
    b('web/controllers/bridge_models_controller', (p) => p.http.web.controllers.bridgeModelsController, [
      '_collectBridgeSources', '_fetchBridgeModels', 'handleBridgesModels'
    ]),
    b('web/controllers/common', (p) => p.http.web.controllers.common, [
      'MAX_BODY_BYTES', 'allowsPrivateBridgeTargets', 'createSsrfSafeLookup',
      'discoverClientModels', 'getClientSessionId', 'getTrustedClientIp',
      'handleChunkLimit', 'isAuthorizedRequest', 'isBrowserClient',
      'isClientConfigured', 'isDeleteConfirmed', 'isLoopbackHost',
      'parseBody', 'resolveSdlcProjectPath', 'sendJson', 'sendSafeError',
      'spawnGatewayDaemon', 'validateBridgeTargetUrl'
    ]),
    b('web/controllers/core_controller', (p) => p.http.web.controllers.coreController, [
      'discoverClientModels', 'handleCoreRoutes'
    ]),
    b('web/controllers/csrf_health', (p) => p.http.web.controllers.csrfHealth, [
      'handleCsrfAndHealth', 'tokenValidator'
    ]),
    b('web/controllers/hitl_controller', (p) => p.http.web.controllers.hitlController, [
      'handleHitlRoutes'
    ]),
    b('web/controllers/model3d_assets', (p) => p.http.web.controllers.model3dAssets, [
      'awaitLiveStagingGlb', 'handleDownloadAssetFile', 'handleLiveStagingGlb', 'handleLiveStagingPng'
    ]),
    b('web/controllers/model_3d_controller', (p) => p.http.web.controllers.model3dController, [
      'handleModel3DRoutes'
    ]),
    b('web/controllers/model3d_image_intake', (p) => p.http.web.controllers.model3dImageIntake, [
      'IMAGE_UPLOAD_MAX_BYTES', 'downsampleRgba', 'encodeRgbaPng', 'normalizeOutputSizeInput', 'sniffImage'
    ]),
    b('web/controllers/model3d_refine_controller', (p) => p.http.web.controllers.model3dRefineController, [
      'loadRefineParent', 'preflightRefineInstruction', 'routeRefineForkRequests'
    ]),
    b('web/controllers/projects_controller', (p) => p.http.web.controllers.projectsController, [
      'collectActiveWorkspaces', 'handleProjectRoutes', 'resolveTargetProjectPath'
    ]),
    b('web/controllers/safety', (p) => p.http.web.controllers.safety, [
      'BodyParseError', 'PRIVATE_TARGET_PATTERNS', 'allowsPrivateBridgeTargets',
      'resolveSdlcProjectPath', 'sendSafeError'
    ]),
    b('web/controllers/sdlc_controller', (p) => p.http.web.controllers.sdlcController, [
      'handleSdlcRoutes'
    ]),
    b('web/controllers/services_controller', (p) => p.http.web.controllers.servicesController, [
      'handleServicesRoutes'
    ]),
    b('web/controllers/services_integrations', (p) => p.http.web.controllers.servicesIntegrations, [
      'handleTelegramRoutes', 'handleWebhookRoutes'
    ]),
    b('web/controllers/skills_controller', (p) => p.http.web.controllers.skillsController, [
      'handleSkillsRoutes'
    ]),
    b('web/controllers/yamanaka_studio_controller', (p) => p.http.web.controllers.yamanakaStudioController, [
      'createYamanakaStudioController', 'handleYamanakaStudioRoutes'
    ]),
    b('web/controllers/yamanaka_studio_helpers', (p) => p.http.web.controllers.yamanakaStudioHelpers, [
      'JOB_ID_RE', 'buildStoryboardPanels', 'checkChromiumAvailable', 'checkFfmpegAvailable',
      'clampEvenDimension', 'decodeJobId', 'parseRangeHeader', 'persistJobMetadata',
      'readJobFromDisk', 'resolveSafeJobDir', 'resolveStudioAnimeRoot', 'serializeJobSummary',
      'validateSpecCompileOptions'
    ])
  ];
}

module.exports = { buildPhase5AdaptersSpecs };
