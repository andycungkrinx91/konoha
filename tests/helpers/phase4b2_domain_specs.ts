'use strict';

/**
 * Phase 4B-2 extracted @konoha/domain module manifest for test_monorepo_layer_packages.
 */
function buildPhase4b2DomainSpecs(domainDist) {
  const d = (srcRel, nsKey, expectedKeys, extra = {}) => ({
    srcRel,
    pkgName: '@konoha/domain',
    pkgDist: domainDist,
    pkgSelect: (pkg) => pkg[nsKey],
    expectedKeys,
    ...extra
  });

  return [
    d('file_tools/common', 'fileToolsCommon', [
      'SKIP_DIR_NAMES', 'SKIP_FILE_NAMES', 'TEXT_EXTENSIONS', 'TRUSTED_KONOHA_TASK_FILE_RE',
      'assertNotSecretPath', 'assertWithinAllowed', 'buildMissingPathHint', 'buildNotDirectoryHint',
      'isIdeInstallationDir', 'isProbablyText', 'isSecretFilePath', 'isTrustedKonohaTaskReadPath',
      'norm', 'realpathOrSelf', 'resolvePath', 'stripWinPrefix', 'walkFiles'
    ]),
    d('file_tools/file_info', 'fileToolsInfo', ['fileInfo', 'run']),
    d('file_tools/find_files_clean', 'fileToolsFindFilesClean', ['findFilesClean', 'run']),
    d('file_tools/get_file_structure', 'fileToolsStructure', ['getFileStructure', 'run']),
    d('file_tools/read_file_head', 'fileToolsReadHead', ['readFileHead', 'run']),
    d('file_tools/read_file_range', 'fileToolsReadRange', ['readFileRange', 'run']),
    d('file_tools/token_efficient_grep', 'fileToolsGrep', ['run', 'tokenEfficientGrep']),
    d('workflow/akatsuki/blue_workflows', 'workflowAkatsukiBlue', ['auditErrorSuppression', 'runBlueTeamWorkflow', 'scanSourceForHiddenErrors']),
    d('workflow/akatsuki/config', 'workflowAkatsukiConfig', ['getAkatsukiConfigPath', 'getAkatsukiEnv', 'getAkatsukiMode', 'isRedTeamEnabled', 'loadAkatsukiConfig', 'saveAkatsukiConfig', 'setAkatsukiEnv', 'setAkatsukiMode', 'setRedTeamEnabled']),
    d('workflow/akatsuki/error_suppression_audit', 'workflowAkatsukiErrorSuppressionAudit', ['auditErrorSuppression', 'collectErrorSuppressionTargets', 'scanSourceForHiddenErrors']),
    d('workflow/akatsuki/init', 'workflowAkatsukiInit', ['addTool', 'getToolStatus', 'initLab', 'installToolset', 'listCustomTools', 'listKaliTools', 'loadKaliToolsCatalog', 'removeTool']),
    d('workflow/akatsuki/lab_audit', 'workflowAkatsukiLabAudit', ['auditRedSkill']),
    d('workflow/akatsuki/lab_db', 'workflowAkatsukiLabDb', ['LAB_DB_ENV', 'closeLabDb', 'getLabDbPath', 'openLabAuditConnection', 'openLabDb', 'purgeLabDb', 'recordRedSkillAudit', 'setupLabSchema']),
    d('workflow/akatsuki/lab', 'workflowAkatsukiLab', ['DECLINE_NO_ENGINE', 'DEFAULT_LAB_NAME', 'HOST_EXECUTION_DENIED_REASON', 'INVALID_LAB_NAME_REASON', '_labChildEnv', '_seedLabKaliTools', 'checkEngineInstalled', 'detectEngines', 'executeInLab', 'getLabStatus', 'getRequiredEngine', 'provisionLab', 'purgeLabDb', 'resolveEngine', 'stopLab', 'teardownLab', 'validateLabPrerequisites']),
    d('workflow/akatsuki/recon', 'workflowAkatsukiRecon', ['AUDIT_DOMAIN_CATALOG', 'STANDARD_ATTACK_METHODS', 'STANDARD_PAYLOAD_LIBRARY', 'buildReconDirective', 'gatherKnowledge', 'resolveAuditDomains']),
    d('workflow/akatsuki/report', 'workflowAkatsukiReport', ['buildRedTeamReportModel', 'generateRedTeamReportPdf']),
    d('workflow/akatsuki/review_gate', 'workflowAkatsukiReviewGate', ['evaluateAkatsukiReview', 'resolveRedTeamFailReason']),
    d('workflow/akatsuki/tool_profiles', 'workflowAkatsukiToolProfiles', ['CURATED_TOOL_REGISTRY']),
    d('workflow/akatsuki/tool_registry', 'workflowAkatsukiToolRegistry', ['CURATED_TOOL_REGISTRY', 'FORBIDDEN_CAPABILITIES', 'VALID_CATEGORIES', 'VALID_SAFETY_CLASSES', 'buildPhaseCommand', 'getToolProfile', 'listSupportedTools', 'planToolExecution', 'validateCustomToolProfile']),
    d('workflow/akatsuki/workflows', 'workflowAkatsukiWorkflows', [
      'AUDIT_DOMAIN_CATALOG', 'CURATED_TOOL_REGISTRY', 'DECLINE_NO_ENGINE', 'DEFAULT_LAB_NAME',
      'HOST_EXECUTION_DENIED_REASON', 'INVALID_LAB_NAME_REASON', 'VALID_CATEGORIES', 'VALID_SAFETY_CLASSES',
      '_evaluateAkatsukiReview', 'auditErrorSuppression', 'buildReconDirective', 'checkEngineInstalled',
      'dispatchAkatsuki', 'executeInLab', 'getLabStatus', 'getRequiredEngine', 'getToolProfile',
      'isRedTeamEnabled', 'isSecurityApplicable', 'listSupportedTools', 'loadAkatsukiConfig',
      'planToolExecution', 'resolveAuditDomains', 'runAkatsukiFinalGate', 'runBlueTeamWorkflow',
      'runRedTeamWorkflow', 'scanSourceForHiddenErrors', 'setRedTeamEnabled', 'teardownLab',
      'validateAuthorization', 'validateCustomToolProfile', 'validateLabPrerequisites'
    ]),
    d('workflow/chunin-intel/chunin_knowledge', 'workflowChuninKnowledge', ['findSimilarChuninKnowledge', 'recordChuninReport', 'saveChuninKnowledge'], { strictIdentity: true }),
    d('workflow/chunin-intel/framer_marketplace_rea', 'workflowChuninFramerRea', ['FRAMER_MARKETPLACE_URL', 'FRAMEWORK_MOTION_3D_BLUEPRINTS', 'RESPONSIVE_VIEWPORTS', 'SUPPORTED_FRAMEWORKS', '_buildDomainCandidateCatalog', 'adaptFramerComponentToFramework', 'discoverFramerMarketplaceComponents', 'getFrameworkMotion3dBlueprint', 'normalizeTargetFramework', 'performFramerComponentREA']),
    d('workflow/jonin-builder/ai_detector', 'workflowJoninAiDetector', ['RULES', '_internals', 'classify', 'detectWebsiteAi', 'detectWebsiteAiAsync', 'evaluateRules']),
    d('workflow/jonin-builder/live_browser_monitor', 'workflowJoninLiveBrowserMonitor', ['DEFAULT_VIEWPORTS', 'auditModernFrontendUi', 'auditProjectUiDirectory', 'buildDevSpawnSpec', 'collectProjectUiSource', 'detectDevServerUrlFromOutput', 'fetchHtmlPage', 'inspectMotionAnd3dCapabilities', 'inspectRenderedHtml', 'isBrowserAutoOpenBlocked', 'normalizeLocalDevUrl', 'openSystemBrowser', 'resolveDevPackageManager', 'resolveSystemBrowserCommand', 'runLiveBrowserMonitor', 'startDevServerWithLiveBrowser', 'verifyInteractiveExperienceWithPlaywright', 'waitForDevServer']),
    d('workflow/jonin-builder/live_browser_playwright', 'workflowJoninLiveBrowserPlaywright', ['verifyInteractiveExperienceWithPlaywright']),
    d('workflow/jonin-builder/project_skill_generator', 'workflowJoninProjectSkillGenerator', ['buildFrontendMaintenanceSkillMarkdown', 'discoverProjectStructure', 'generateAndIndexProjectFrontendSkill', 'toProjectSlug'], { strictIdentity: true }),
    d('workflow/kage-reviewer/advisor_monitor', 'workflowKageAdvisorMonitor', ['ADVISOR_MODES', 'MAX_ADVISOR_TURN_BYTES', 'MAX_ADVISOR_TURN_TOKENS', 'acknowledgeAdvisorSteers', 'buildAdvisorCoreCharter', 'buildClientSteerCall', 'buildInterruptCorrectionDirective', 'checkPlanTodoGoalDrift', 'clampAdvisorBytes', 'consumeAdvisorSteerContext', 'driftOverlapRatio', 'enqueueAdvisorSteer', 'estimateTokens', 'evaluateWorkerTurn', 'evaluateWorkerTurnAsync', 'evictStaleAdvisorState', 'formatSteerInjectionBlock', 'initAdvisorSessionSupervisor', 'isDriftAmbiguous', 'peekPendingAdvisorSteers', 'retrieveAdvisorDynamicContext', 'superviseLifecycleStage']),
    d('workflow/kage-reviewer/advisor_steering', 'workflowKageAdvisorSteering', ['STEERS_FILENAME', 'acknowledgeAdvisorSteers', 'buildClientSteerCall', 'checkPlanTodoGoalDrift', 'consumeAdvisorSteerContext', 'enqueueAdvisorSteer', 'extractDomainTokens', 'formatSteerInjectionBlock', 'initAdvisorSessionSupervisor', 'peekPendingAdvisorSteers']),
    d('workflow/kage-reviewer/docs_ai_constants', 'workflowKageDocsAiConstants', ['AI_BUZZWORDS', 'AI_COLLOCATIONS', 'GENERATOR_SIGNATURES', 'WATERMARK_PATTERNS']),
    d('workflow/kage-reviewer/docs_ai_detector', 'workflowKageDocsAiDetector', ['AI_BUZZWORDS', 'GENERATOR_SIGNATURES', 'WATERMARK_PATTERNS', 'detectDocsAi']),
    d('workflow/kage-reviewer/docs_ai_extractors', 'workflowKageDocsAiExtractors', ['extractDocx', 'extractPdf', 'extractPptx', 'extractXlsx', 'extractZipEntryPureJs', 'listZipEntries', 'listZipEntriesPureJs', 'parseZipCentralDirectory', 'readZipEntry']),
    d('workflow/kage-reviewer/docs_ai_heuristics', 'workflowKageDocsAiHeuristics', ['analyzeParagraphBurstiness', 'calculateBurstiness']),
    d('workflow/kage-reviewer/sdlc_contract_store', 'workflowKageSdlcContractStore', ['CONTRACT_JSONL_NAME', 'CONTRACT_SCHEMA_VERSION', 'ensureContractsTable', 'getContracts', 'getLatestContract', 'getLatestPlanFromContract', 'readContractJsonlRecords', 'recordContract', 'writeContractJsonlRecord', 'writeFinalReportContract', 'writePlanContract']),
    d('workflow/kage-reviewer/sdlc_manager', 'workflowKageSdlcManager', [
      'GateLevel', 'checkReadiness', 'clearTasks', 'createTask', 'deleteTask', 'deleteTasks',
      'detectReviewIndependence', 'evaluateAntiSlopDeliveryGate', 'generateSlopFixTask', 'generateTaskId',
      'getContracts', 'getLatestContract', 'getLatestPlanFromContract', 'getProjectSdlcConfig', 'getTask',
      'hasExplicitHitlEnabled', 'listTasks', 'reconcileStaleTasks', 'recordContract', 'recordEvidence',
      'recordSlopResult', 'restartTask', 'resumeTask', 'safeJsonParse', 'setProjectSdlcConfig',
      'updateTask', 'writeFinalReportContract', 'writePlanContract'
    ]),
    d('workflow/kage-reviewer/sdlc_readiness', 'workflowKageSdlcReadiness', ['CREATION_WORDS', 'DOMAIN_KEYWORDS', 'FILE_PATH_REGEX', 'PLACEHOLDER_REGEX', 'checkReadiness', 'detectReviewIndependence', 'evaluateAntiSlopDeliveryGate', 'evaluateSurgicalBugFixGuard', 'generateSlopFixTask', 'hasExplicitRefactorIntent', 'isKonohaRepository', 'resolveProjectAcceptanceCriteria']),
    d('workflow/kage-reviewer/skill_guardian', 'workflowKageSkillGuardian', ['DANGEROUS_PATTERNS', 'GUARDIAN_THRESHOLD', 'buildSanitizedEnvironment', 'installSkillWithGuardian', 'recordGuardianFindingToKnowledge', 'scanSkillDirectory', 'validateSkillSourceTarget']),
    d('workflow/kage-reviewer/structured_judgment', 'workflowKageStructuredJudgment', ['SJ_AMBIGUITY_MARGIN', 'SJ_CACHE_MAX', 'SJ_FALLBACK_TTL_MS', 'SJ_MAX_TOKENS', 'SJ_MIN_CONFIDENCE', 'SJ_MODEL_TIMEOUT_MS', 'SJ_PROMPT_CHARS', 'clearJudgmentCache', 'judgeDrift', 'judgeRoute']),
    d('workflow/qa-automation/qa_codify', 'workflowQaCodify', ['buildSpecFile', 'findProjectRoot', 'getSha256', 'qaCodify', 'stripAnsi', 'verifyFlowExecution']),
    d('workflow/qa-automation/qa_retention', 'workflowQaRetention', ['copyFailureEvidence', 'ensureQaGitignore', 'getProjectOutputDirs', 'runQaRetention']),
    d('workflow/qa-automation/qa_runner', 'workflowQaRunner', ['PLAYWRIGHT_ARTIFACT_ARGS', 'buildPlaywrightEnv', 'localPlaywrightBin', 'playwrightExec', 'playwrightExecAsync', 'resolveTargetProjectDir', 'verifyPlaywrightSpec']),
    d('workflow/qa-automation/qa_tools', 'workflowQaTools', ['cancelQaRun', 'copyFailureEvidence', 'ensureQaGitignore', 'getProjectOutputDirs', 'getQaRunStatus', 'getSha256', 'qaCodify', 'qaE2eRun', 'qaE2eRunAsync', 'runQaRetention', 'stripAnsi']),
    d('workflow/sannin-orchestrator/workflow_reminder', 'workflowSanninReminder', ['REMINDER', 'detectActiveHookClient', 'runWorkflowReminder']),
    d('workflow/tokubetsu-scribe/chromium_utils', 'workflowDocChromiumUtils', ['escapeHtml', 'getPlaywright', 'launchChromium', 'setupOfflineInterception']),
    d('workflow/tokubetsu-scribe/doc_engine_animation', 'workflowDocAnimation', ['EDGE_PERIOD_SEC', 'animationExport', 'resolveDurationSec', 'validateAnimatedWebP']),
    d('workflow/tokubetsu-scribe/doc_engine_diagram_export', 'workflowDocDiagramExport', ['diagramExport']),
    d('workflow/tokubetsu-scribe/doc_engine_diagram', 'workflowDocDiagram', ['diagramCreate']),
    d('workflow/tokubetsu-scribe/doc_engine_docx_pdf', 'workflowDocDocxPdf', ['documentCreate']),
    d('workflow/tokubetsu-scribe/doc_engine_docx', 'workflowDocDocx', ['createDocxDocument']),
    d('workflow/tokubetsu-scribe/doc_engine_mermaid', 'workflowDocMermaid', ['buildMermaid']),
    d('workflow/tokubetsu-scribe/doc_engine_pdf', 'workflowDocPdf', ['createPdfDocument']),
    d('workflow/tokubetsu-scribe/doc_engine_presentation', 'workflowDocPresentation', ['addInlineImage', 'presentationCreate']),
    d('workflow/tokubetsu-scribe/doc_engine_spreadsheet', 'workflowDocSpreadsheet', ['sanitizeFormula', 'spreadsheetCreate']),
    d('workflow/tokubetsu-scribe/document_cover_docx', 'workflowDocCoverDocx', ['buildChipTable', 'buildMetaCell', 'buildMetadataTable', 'renderDocxGradientTable', 'renderDocxNativeCover']),
    d('workflow/tokubetsu-scribe/document_cover_svg', 'workflowDocCoverSvg', ['buildGenerativeCoverArtSvg', 'buildGeometricPolyhedraSvg', 'buildIsometricMonolithSvg', 'buildOrbitalRingsSvg', 'buildWaveRibbonSvg', 'makeIsoBlock']),
    d('workflow/tokubetsu-scribe/document_cover', 'workflowDocCover', ['COVER_MODELS', 'GRADIENT_THEMES', 'buildChipTable', 'buildGenerativeCoverArtSvg', 'buildGeometricPolyhedraSvg', 'buildIsometricMonolithSvg', 'buildMetaCell', 'buildMetadataTable', 'buildOrbitalRingsSvg', 'buildWaveRibbonSvg', 'makeIsoBlock', 'renderCoverArtworkHtml', 'renderCoverArtworkPng', 'renderCoverBackgroundArtworkHtml', 'renderCoverBackgroundArtworkPng', 'renderDocxGradientTable', 'renderDocxNativeCover', 'renderHtmlGradientBar', 'selectCoverModel', 'selectGradientTheme']),
    d('workflow/tokubetsu-scribe/document_engine_common', 'workflowDocEngineCommon', ['cleanHexColor', 'resolveDynamicOutputPath']),
    d('workflow/tokubetsu-scribe/document_engine', 'workflowDocEngine', ['animationExport', 'buildMermaid', 'diagramCreate', 'diagramExport', 'documentCreate', 'presentationCreate', 'spreadsheetCreate', 'validateAnimatedWebP'])
  ];
}

module.exports = { buildPhase4b2DomainSpecs };
