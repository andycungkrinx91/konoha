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
    k('db_bridges', 'dbBridges', ["autoMigrateJsonIfNeeded","auto_migrate_json_if_needed","deleteBridge","delete_bridge","getDbConnection","get_db_connection","listBridges","list_bridges","migrateBridgesEncryption","migrate_bridges_encryption","setEnabled","setStreamUsage","set_enabled","set_stream_usage","upsertBridge","upsert_bridge"], { strictIdentity: true }),
    k('db_recovery', 'dbRecovery', ["autoRecoverIfNeeded","buildSafeTableDdl","checkDatabase","checkIntegrity","createSchemaNeutralizedProbe","detectCorruption","findLatestVerifiedBackup","restoreDatabase","salvageDatabase","salvageViaNeutralizedSchema","validateDatabasePath"], { strictIdentity: true }),
    k('db_savings', 'dbSavings', ["backfillFabricatedFloors","calculateAllModelTokens","computeNetSavings","getSavingsReport","queryInputSavingsCost","queryStats","sanitizeLegacyRecords"], { strictIdentity: true }),
    k('context_compaction', 'contextCompaction', ["AGENT_INPUT_TOKENS","DEFAULT_AGENT_INPUT_TOKEN_QUOTA","QUOTA_MAX","QUOTA_MIN","captureLangGraphCompactionState","compactAndBuildLatestCondition","evaluateAgentQuotaTurn","getLatestLangGraphCompactionState","prepareAgentTurnEnvelope","resetAgentInputTokens","resolveCompactionThreadRef","resolveDynamicInputQuota"], { strictIdentity: true }),
    k('aislop_config', 'aislopConfig', ["DEFAULT_GLOBAL_AISLOP_EXCLUDES","DEFAULT_GLOBAL_AISLOP_IGNORE_PATTERNS","buildClientAislopEnv","buildDefaultAislopConfigYaml","buildDefaultAislopIgnoreContent","ensureClientAislopConfig","getClientAislopPaths","normalizeAislopClient","normalizeAislopConfigObject","readIgnorePatternsFile","resolveClientAislopConfig"]),
    k('webhook_manager', 'webhookManager', ["createWebhook","deleteWebhook","dispatchWebhookEvent","getWebhook","listWebhooks","sendWebhookPayload","toPublicWebhook","updateWebhook","validateWebhookUrl"], { strictIdentity: true })
  ];
}

module.exports = { buildPhase4b3KernelSpecs };
