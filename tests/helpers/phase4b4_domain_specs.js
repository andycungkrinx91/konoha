'use strict';

/**
 * Phase 4B-4 extracted @konoha/domain module manifest for test_monorepo_layer_packages.
 */
function buildPhase4b4DomainSpecs(domainDist) {
  const d = (srcRel, nsKey, expectedKeys, extra = {}) => ({
    srcRel,
    pkgName: '@konoha/domain',
    pkgDist: domainDist,
    pkgSelect: (pkg) => pkg[nsKey],
    expectedKeys,
    ...extra
  });

  return [
    d('memory_brain', 'memoryBrain', [
      'VALID_DOMAINS', 'VALID_LIFECYCLE_STATUSES', 'VALID_VERIFICATION_STATUSES',
      'assertDurableKnowledgeSafe', 'correctMemory', 'deleteKnowledge', 'explainRelation',
      'extractDeterministicRelations', 'formatKnowledgeRecord', 'getMemoryHistory',
      'linkMemories', 'listKnowledge', 'recall', 'recallAsync', 'remember',
      'restoreMemoryFromAudit', 'revertMaintenanceRun', 'runMemoryMaintenance',
      'saveKnowledge', 'supersedeMemory', 'traverseKnowledgeGraph', 'verifyMemory', 'withdrawMemory'
    ]),
    d('memory_brain_export', 'memoryBrainExport', [
      'benchmarkRetrieval', 'exportMemoryBrain', 'importMemoryBrain', 'rebuildMemoryIndex'
    ]),
    d('memory_brain_graph', 'memoryBrainGraph', [
      'VALID_RELATION_TYPES', 'explainRelation', 'extractDeterministicRelations',
      'linkMemories', 'traverseKnowledgeGraph'
    ], { strictIdentity: true }),
    d('memory_brain_lifecycle', 'memoryBrainLifecycle', [
      'VALID_DOMAINS', 'VALID_LIFECYCLE_STATUSES', 'VALID_VERIFICATION_STATUSES',
      'correctMemory', 'getMemoryHistory', 'recordAuditEvent', 'restoreMemoryFromAudit',
      'supersedeMemory', 'verifyMemory', 'withdrawMemory'
    ], { strictIdentity: true }),
    d('memory_brain_maintenance', 'memoryBrainMaintenance', [
      'revertMaintenanceRun', 'runMemoryMaintenance'
    ], { strictIdentity: true }),
    d('memory_provider_adapter', 'memoryProviderAdapter', [
      'GBrainMemoryAdapter', 'MemoryProviderAdapter', 'NativeSqliteMemoryProvider', 'getMemoryProvider'
    ]),
    d('persona_memory', 'personaMemory', [
      'DB_PATH', 'appendSessionFilter', 'benchmarkRetrieval', 'computeProjectHash',
      'compute_project_hash', 'correctMemory', 'countMemories', 'count_memories',
      'deleteKnowledge', 'deleteMemory', 'deleteProject', 'delete_memory', 'delete_project',
      'detectProjectStack', 'detect_project_stack', 'explainRelation', 'exportMemoryBrain',
      'formatMemoriesForPrompt', 'formatProjectContextForPrompt', 'formatSoulBehavior',
      'format_memories_for_prompt', 'format_project_context_for_prompt', 'format_soul_behavior',
      'getDb', 'getDefaultDbPath', 'getFlowSkills', 'getMemoryHistory', 'getMemoryProvider',
      'getProjectProfile', 'getSoul', 'get_db', 'get_flow_skills', 'get_project_profile', 'get_soul',
      'importMemoryBrain', 'initMemoryTables', 'init_memory_tables', 'linkMemories', 'listKnowledge',
      'listMemories', 'listProjects', 'list_memories', 'list_projects', 'memoryContentExists',
      'memory_content_exists', 'parseSoulMarkdown', 'pruneAllProjects', 'pruneMemories',
      'pruneProjectMemories', 'pruneSessionMemories', 'prune_all_projects', 'prune_memories',
      'prune_project_memories', 'prune_session_memories', 'queryMemories', 'query_memories',
      'rebuildMemoryIndex', 'recall', 'recallAsync', 'recordFlowSkill', 'record_flow_skill',
      'remember', 'resolveSoulPath', 'restoreMemoryFromAudit', 'revertMaintenanceRun',
      'runMemoryMaintenance', 'saveKnowledge', 'saveMemory', 'saveOrUpdateProject',
      'save_memory', 'save_or_update_project', 'supersedeMemory', 'traverseKnowledgeGraph',
      'verifyMemory', 'withdrawMemory'
    ], { strictIdentity: true }),
    d('persona_memory_items', 'personaMemoryItems', [
      'appendSessionFilter', 'countMemories', 'deleteMemory', 'getFlowSkills',
      'listMemories', 'memoryContentExists', 'pruneMemories', 'pruneProjectMemories',
      'pruneSessionMemories', 'queryMemories', 'recordFlowSkill', 'saveMemory'
    ]),
    d('persona_memory_projects', 'personaMemoryProjects', [
      'DB_PATH', 'computeProjectHash', 'deleteProject', 'detectProjectStack', 'getDb',
      'getDefaultDbPath', 'getProjectProfile', 'initMemoryTables', 'listProjects',
      'pruneAllProjects', 'refreshProjectStacks', 'saveOrUpdateProject'
    ], { strictIdentity: true }),
    d('persona_memory_soul', 'personaMemorySoul', [
      'UNIVERSAL_ADHD_STANDARD', 'UNIVERSAL_STE100_STANDARD', 'formatMemoriesForPrompt',
      'formatProjectContextForPrompt', 'formatSoulBehavior', 'getSoul', 'parseSoulMarkdown', 'resolveSoulPath'
    ]),
    d('soul_seeds', 'soulSeeds', ['SOUL_ARCHETYPE_SEED', 'seedSoulArchetypes']),
    d('soul_sync', 'soulSync', ['backupOnce', 'resolveSoulSource', 'syncSoulAcrossClients']),
    d('agent_contract', 'agentContract', [
      'CONTRACT_END', 'CONTRACT_START', 'CONTRACT_VERSION', 'buildAgentContract',
      'buildContractManifest', 'buildLightweightContract', 'buildMainAgentContract',
      'buildManagedContract', 'buildProhibitedActionBlock', 'buildSubagentContract',
      'getClientContract', 'validateContractText'
    ], { strictIdentity: true }),
    d('agent_file_safety', 'agentFileSafety', [
      'AGENT_OWNERSHIP_MARKER', 'DEFAULT_ROLE_DESCRIPTIONS', 'TOML_OWNERSHIP_MARKER',
      'getRoleDescription', 'isKonohaManagedRuleFile', 'isKonohaOwnedAgentFile',
      'isReadOnlyAgent', 'isRouterAgent', 'listAgentConflicts', 'restoreNonKonohaRuleFiles',
      'snapshotNonKonohaRuleFiles', 'writeAgentFileSafe', 'writeManagedFileSafe'
    ]),
    d('agent_stats', 'agentStats', ['computeStats', 'getAgentStats', 'normalizeAgentName', 'pruneAgentStats']),
    d('canonical_skills', 'canonicalSkills', [
      'CANONICAL_SKILL_NAMES', 'KNOWN_EMBEDDED_REFERENCE_SKILLS', 'getEmbeddedReferenceSkills',
      'isCanonicalSkill', 'isEmbeddedReference', 'pruneObsoleteStandaloneSkills'
    ]),
    d('global_skill_sync', 'globalSkillSync', [
      'collectCanonicalSkillFiles', 'getGlobalHarnessSkillTargets', 'resolveCanonicalTemplatesRoot',
      'syncAllGlobalClientSkills', 'syncSingleManagedResource'
    ]),
    d('project_skill_indexer', 'projectSkillIndexer', [
      'autoDetectSkills', 'autoMigrateProjectSkills', 'querySkillsByKeyword'
    ]),
    d('skill_authorization', 'skillAuthorization', [
      'LAB_DB_ISOLATION_VIOLATION', 'RED_MODE_AGENTS', 'RED_SKILLS', 'RED_SKILL_PREFIXES',
      'RED_SKILL_ROOTS', 'RED_SKILL_TAGS', 'SKILL_AUTHORIZATION_DENIED', 'assertLabDbPath',
      'authorizationDeniedResult', 'authorizeSkillAccess', 'classifySkill', 'findUnauthorizedSkill',
      'getLabDbDir', 'getMainDbPath', 'isLabDbPath', 'lookupSkillTags'
    ]),
    d('skill_package_resolver', 'skillPackageResolver', [
      'NAME_PREFIX', 'SCOPE', 'getSkillPackageDirs', 'readSkillPackage', 'resolveSkillPackages'
    ]),
    d('migrate_helpers', 'migrateHelpers', [
      'autoDetectSkills', 'classifySkillSourceProvenance', 'extractTagsFromFilename',
      'extractTagsFromFrontmatter', 'hasSkillFiles', 'isSafeExternalSkillFile',
      'normalizeLegacySkillNames', 'optimizeContent', 'parseCliArgs',
      'parseCyberSkillFrontmatter', 'printSummary', 'resolveCandidateSkillRoots',
      'seedAgents', 'shieldPromptInjection', 'verifyRequiredSkills'
    ]),
    d('migrate_references', 'migrateReferences', [
      '_collectDocFiles', '_migrateCyberSkills', '_migrateDocumentation',
      '_migrateReferences', '_migrateRootReferences'
    ], { strictIdentity: true }),
    d('cyber_pack', 'cyberPack', [
      'CONSENT_TEXT', 'MIGRATION_ID', 'PACK_ASSET_DIR', 'PACK_DIR_NAME', 'PACK_OWNER',
      'createTar', 'getConsentPath', 'getManifestPath', 'getPackDir', 'getSkillsDir',
      'getState', 'install', 'purgeLegacyResidue', 'readTar', 'remove', 'status'
    ], { strictIdentity: true }),
    d('migrate', 'migrate', [
      'SOUL_ARCHETYPE_SEED', '_refsStale', 'autoDetectSkills', 'extractTagsFromFilename',
      'extractTagsFromFrontmatter', 'migrate', 'migrateSkill', 'migrateSingleSkill',
      'migrate_skills', 'normalizeLegacySkillNames', 'normalize_legacy_skill_names',
      'optimizeContent', 'printSummary', 'runMigration', 'seedAgents', 'seedSoulArchetypes',
      'setupDb', 'shieldPromptInjection', 'verifyRequiredSkills', 'verify_required_skills'
    ], { strictIdentity: true }),
    d('langgraph_checkpointer', 'langgraphCheckpointer', ['KonohaCheckpointSaver'])
  ];
}

module.exports = { buildPhase4b4DomainSpecs };
