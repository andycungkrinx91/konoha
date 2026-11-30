'use strict';

/**
 * Phase 4B-3 extracted @konoha/kernel module manifest for test_monorepo_layer_packages.
 */
function buildPhase4b3KernelSpecs(kernelDist) {
  const k = (srcRel, nsKey, expectedKeys, extra = {}) => ({
    srcRel,
    pkgName: '@konoha/kernel',
    pkgDist: kernelDist,
    pkgSelect: (pkg) => pkg[nsKey],
    expectedKeys,
    ...extra
  });

  return [
    k('auth', 'auth', ["authenticate","checkLoginRateLimit","destroyAllSessions","destroySession","getAuthConfig","getAuthStatus","getLoginRateLimitSize","getSession","hashPassword","recordLoginFailure","resetAuthToDefault","resetLoginRateLimit","resetPasswordToDefault","resolveBootstrapPassword","setupInitialPassword","updatePassword","verifyPasswordHash"]),
    k('auth_rate_limit', 'authRateLimit', ["RATE_LIMIT_IDLE_MS","RATE_LIMIT_MAX_ENTRIES","checkLoginRateLimit","getLoginRateLimitSize","recordLoginFailure","resetLoginRateLimit"]),
    k('session_token', 'sessionToken', ["TOKEN_FILE_NAME","generateSessionToken","getTokenFilePath","persistSessionToken","readPersistedTokenAgeMs","readSessionToken"]),
    k('network_guard', 'networkGuard', ["MAX_HTTP_RESPONSE_BYTES","MAX_SSRF_REDIRECT_HOPS","classifyIpAddress","createSsrfSafeLookup","httpGetWithSsrfProtection","isLoopbackHost","normalizeHostname","validateSafeHttpUrl"]),
    k('mcp_orphan_guard', 'mcpOrphanGuard', ["pidAlive","readPidFile","startDaemonOrphanGuard","startStdioOrphanGuard"]),
    k('db_agents', 'dbAgents', ["autoMigrateYamlToDb","auto_migrate_yaml_to_db","bulkImportAgents","bulk_import_agents","deleteAgent","delete_agent","getDbConnection","get_db_connection","importYamlToDb","import_yaml_to_db","listAgents","list_agents","syncDbToYaml","sync_db_to_yaml","upsertAgent","upsert_agent"]),
    k('db_bridges', 'dbBridges', ["autoMigrateJsonIfNeeded","auto_migrate_json_if_needed","deleteBridge","delete_bridge","getDbConnection","get_db_connection","listBridges","list_bridges","migrateBridgesEncryption","migrate_bridges_encryption","setEnabled","setStreamUsage","set_enabled","set_stream_usage","upsertBridge","upsert_bridge"], { strictIdentity: true }),
    k('db_recovery', 'dbRecovery', ["autoRecoverIfNeeded","buildSafeTableDdl","checkDatabase","checkIntegrity","createSchemaNeutralizedProbe","detectCorruption","findLatestVerifiedBackup","restoreDatabase","salvageDatabase","salvageViaNeutralizedSchema","validateDatabasePath"], { strictIdentity: true }),
    k('db_recovery_salvage', 'dbRecoverySalvage', ["buildSafeTableDdl","createSchemaNeutralizedProbe","quoteIdent","salvageDatabase","salvageViaNeutralizedSchema"]),
    k('db_savings', 'dbSavings', ["backfillFabricatedFloors","calculateAllModelTokens","computeNetSavings","getSavingsReport","queryInputSavingsCost","queryStats","sanitizeLegacyRecords"], { strictIdentity: true }),
    k('db_stats', 'dbStats', ["getDbStats"]),
    k('config_backup_manager', 'configBackupManager', ["SUPPORTED_CLIENTS","backupAllDetectedClients","backupClientConfigs","backupConfigFile","computeSha256","detectFormat","ensureBackupBeforeModify","formatBackupSummaryLines","getBackupRoot","getBackupsRoot","getClientConfigMap","getHomeDir","getKonohaRoot","getOwnershipManifestPath","inferClientAndScope","listClientBackups","loadOwnershipManifest","recordOwnership","restoreFromBackupSnapshot","restoreLatestClientBackups","saveOwnershipManifest","stripJsonComments","validateFileSyntax","verifyBackupIntegrity"]),
    k('config_merger', 'configMerger', ["KONOHA_END_TAG","KONOHA_START_TAG","applyTargetedTextPatch","computeLineDiffPatch","mergeJsonConfigAppendOnly","mergeJsonConfigFile","mergeObjectAppendOnly","mergePlainTextAppendOnly","mergeTextManagedBlock","mergeTomlConfigAppendOnly","mergeTomlConfigFile","mergeTomlSectionsAppendOnly","mergeXmlConfigAppendOnly","mergeXmlConfigFile","mergeYamlConfigAppendOnly","mergeYamlConfigFile","removeKonohaOwnedEntries"]),
    k('runtime_resolver', 'runtimeResolver', ["checkNodeCandidate","isNodeVersionCompatible","parseNodeVersion","resolveCompatibleNode","resolveCompatibleNodeEnv","writeNodeExecPathRecord","writePythonCmdRecord"]),
    k('runtime_state', 'runtimeState', ["AGENTS_DIR","CLAUDE_DIR","CURSOR_DIR","GEMINI_DIR","HOME","KONOHA_DIR","getActiveClient","getActiveSessionId","getWorkspaceRoot","isIdeInstallationDir","isPathVisible","konohaTmp","normCase","setActiveClient","setActiveSessionId","setWorkspaceRoot","uriToPath"]),
    k('uvx_runtime', 'uvxRuntime', ["AISLOP_PACKAGE","resolveUvxExecutablePath"]),
    k('hf_cache_resolver', 'hfCacheResolver', ["SEMANTIC_SEARCH_ENV","configureHfEnv","dirHasModelArtifacts","hasCachedRepoFiles","isHfOffline","isSemanticSearchEnabled","resolveCacheSearchDirs","resolveCachedRepoLocation","resolveDefaultPackageCacheDir","resolveHfCacheOverride","resolveHubSnapshotDir","resolveStandardHfHubCacheDir"]),
    k('embed_batching', 'embedBatching', ["EMBED_CHARS_PER_TOKEN","hashNormalizedText","makeEmbedCacheKey","normalizeForEmbedding","planEmbedBatches"]),
    k('embed_diagnostics', 'embedDiagnostics', ["RULES","classifyEmbedFailure","formatEmbedFailure"]),
    k('embed_threads', 'embedThreads', ["THREAD_CEILING","embedThreadCount","logicalCpuCount","readSmtTopology","threadCountFor"]),
    k('gpu_telemetry', 'gpuTelemetry', ["getGpuMetrics","getGpuTelemetry","getGpuTelemetryAsync","resetGpuTelemetryCache"]),
    k('vector_backfill', 'vectorBackfill', ["backfillAllEmbeddings","indexSingleSkillChunks"]),
    k('vector_chunker', 'vectorChunker', ["accumulateParagraphs","chunkDocument","partitionSections","reciprocalRankFusion","splitLongBlock"]),
    k('vector_extension', 'vectorExtension', ["SQLITE_VECTOR_VERSION","VECTOR_DIMENSION","enableLoadExtensionSafe","ensureVectorExtension","getPlatformAssetInfo","getPlatformTag","getVendorDir","initVectorTableIfSupported","loadVectorExtension"]),
    k('vector_pipeline', 'vectorPipeline', ["DEFAULT_EMBED_BATCH_SIZE","DEFAULT_EMBED_MAX_LENGTH","DEFAULT_RERANK_BATCH_SIZE","DEFAULT_RERANK_MAX_LENGTH","EMBED_DIM","EMBED_MODEL_REPO","EmbeddingRuntimeUnavailableError","RERANK_MODEL_REPO","SEMANTIC_SEARCH_ENV","_EMBED_CACHE","_MAX_EMBED_CACHE","cosineSimilarity","embedBatch","embedText","embedThreadCount","formatCodeForRerank","getBundledModelsDir","getEmbedPipeline","getRerankPipeline","getRuntimeStatus","hashNormalizedText","isSemanticCapable","isSemanticSearchEnabled","makeEmbedCacheKey","normalizeForEmbedding","rerank","resetPipelinesForTest"]),
    k('vector_search', 'vectorSearch', ["EMBED_MODEL_REPO","EmbeddingRuntimeUnavailableError","RERANK_MODEL_REPO","_EMBED_CACHE","backfillAllEmbeddings","chunkDocument","cosineSimilarity","embedBatch","embedText","enableLoadExtensionSafe","enable_load_extension_safe","ensureVectorExtension","findSkillHybrid","findSkillSemantic","getEmbedPipeline","getPlatformAssetInfo","getPlatformTag","getRerankPipeline","getRuntimeStatus","getVendorDir","hashNormalizedText","indexSingleSkillChunks","initVectorTableIfSupported","isSemanticSearchEnabled","loadVectorExtension","makeEmbedCacheKey","normalizeForEmbedding","reciprocalRankFusion","rerank","resetPipelinesForTest","scanNearestChunks","searchChunksRAG"]),
    k('context_budget', 'contextBudget', ["ANCHOR_LINE_RE","extractKeyMiddleAnchors","sliceBytesPreservingHeadMiddleTail","slicePreservingHeadMiddleTail"]),
    k('context_compaction', 'contextCompaction', ["AGENT_INPUT_TOKENS","DEFAULT_AGENT_INPUT_TOKEN_QUOTA","QUOTA_MAX","QUOTA_MIN","captureLangGraphCompactionState","compactAndBuildLatestCondition","evaluateAgentQuotaTurn","getLatestLangGraphCompactionState","prepareAgentTurnEnvelope","resetAgentInputTokens","resolveCompactionThreadRef","resolveDynamicInputQuota"], { strictIdentity: true }),
    k('provider_sources', 'providerSources', ["PROBE_TIMEOUT_MS","findCredentialLeaks","isLoopbackHost","parseModelsPayload","probeOpenAiCompatibleEndpoint"]),
    k('provider_usage_logger', 'providerUsageLogger', ["PROVIDER_USAGE_SOURCES","recordProviderUsage"]),
    k('task_notification_bus', 'taskNotificationBus', ["emitTaskCompletedNotification","registerTaskCompletedNotifier"]),
    k('live_activity_attribution', 'liveActivityAttribution', ["SELF_LOGGING_TOOLS","TOOL_DEFAULT_AGENTS","UNATTRIBUTED_AGENTS","inferAgentFromTool","inferSessionOwnerHint","isSelfLoggingTool","isUnattributedAgent","resolveAttributedAgent"]),
    k('live_activity_state', 'liveActivityState', ["DISK_WRITE_COALESCE_MS","HANDOFF_RETENTION_MS","LIVE_ACTIVE_TTL_MS","LIVE_EXECUTING_TTL_MS","LIVE_WAITING_TTL_MS","SELF_LOGGING_TOOLS","SESSION_LIVE_WINDOW_MS","TOOL_CALL_LIVE_BURST_MS","TOOL_DEFAULT_AGENTS","UNATTRIBUTED_AGENTS","beginLiveToolExecution","clearLiveAgentHandoffs","clearLiveAgentPid","clearSessionAgentOverride","endLiveToolExecution","flushPendingDiskWrites","getLiveAgentsDir","getSessionAgentOverride","inferAgentFromTool","inferSessionOwnerHint","isSelfLoggingTool","isUnattributedAgent","liveActivityEvents","normalizeHarnessState","readLiveAgentHandoffs","readLiveAgentStates","recordLiveAgentHandoff","recordLiveAgentState","resetLiveActivityMemory","resolveAttributedAgent","setSessionAgentOverride"]),
    k('guardrail_exceptions', 'guardrailExceptions', ["AUDIT_RELATIVE_PATH","DEFAULT_EXCEPTION_TTL_MS","EXCEPTIONS_RELATIVE_PATH","GUARDRAIL_STATE_FILES","MAX_EXCEPTION_TTL_MS","MIN_JUSTIFICATION_CHARS","NON_ACCEPTABLE_CODES","appendGuardrailAudit","guardrailAuditPath","guardrailExceptionsPath","readGuardrailExceptions","recordGuardrailException","revokeGuardrailExceptions"]),
    k('guardrail_plugin_templates', 'guardrailPluginTemplates', ["PLUGIN_GUARD_BRIDGE_TS","PLUGIN_HOOKS_JSON","PLUGIN_MANIFEST_JSON"]),
    k('aislop_config', 'aislopConfig', ["DEFAULT_GLOBAL_AISLOP_EXCLUDES","DEFAULT_GLOBAL_AISLOP_IGNORE_PATTERNS","buildClientAislopEnv","buildDefaultAislopConfigYaml","buildDefaultAislopIgnoreContent","ensureClientAislopConfig","getClientAislopPaths","normalizeAislopClient","normalizeAislopConfigObject","readIgnorePatternsFile","resolveClientAislopConfig"]),
    k('aislop_scan_runner', 'aislopScanRunner', ["main","runAislopScanPayload"]),
    k('docs_freshness', 'docsFreshness', ["MAX_FILES","REPO_ROOT","collectDocsDrift"]),
    k('webhook_manager', 'webhookManager', ["createWebhook","deleteWebhook","dispatchWebhookEvent","getWebhook","listWebhooks","sendWebhookPayload","toPublicWebhook","updateWebhook","validateWebhookUrl"], { strictIdentity: true })
  ];
}

module.exports = { buildPhase4b3KernelSpecs };
