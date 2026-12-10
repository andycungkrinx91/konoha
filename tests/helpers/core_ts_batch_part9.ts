'use strict';

/**
 * Core TS batch behavioral and export checks — Part 9 (Batches 18 through 24).
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  REPO_ROOT,
  assertPureTsCompiled,
  withBatchIsolation,
  setProcessHome
} = require('./core_ts_batch_shared.ts');

/** Run Core TS Batch 18 checks: LangGraph leaf nodes, document diagram export, completion helpers, hitl_picker, akatsuki recon. */
async function runBatch18() {
  await withBatchIsolation('konoha-b18-', async (tmpRoot, cleanups) => {
    const homeDir = path.join(tmpRoot, 'home');
    const konohaDir = path.join(homeDir, '.konoha');
    const taskDir = path.join(tmpRoot, 'task');
    const outDir = path.join(tmpRoot, 'out');
    fs.mkdirSync(konohaDir, { recursive: true });
    fs.mkdirSync(taskDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    const dbPath = path.join(konohaDir, 'konoha.db');
    setProcessHome(homeDir);
    process.env.KONOHA_DB_PATH = dbPath;

    const db = require(path.join(REPO_ROOT, 'dist/src/db'));
    const conn = db.getConnection(dbPath);
    db.setupSchema(conn);
    conn.close();

    const { briefNode } = require(path.join(REPO_ROOT, 'dist/src/mcp/langgraph/nodes/brief'));
    const briefRes = await briefNode({ taskDir, prompt: 'Verify brief', plan: 'Step 1', tokenBudget: 4096 });
    assert.strictEqual(briefRes.phase, 'todo');
    assert.strictEqual(briefRes.resumeNode, 'node_todo');
    assert.strictEqual(briefRes.brief.objective, 'Verify brief');

    const { errorNode } = require(path.join(REPO_ROOT, 'dist/src/mcp/langgraph/nodes/error'));
    const errRes = await errorNode({ taskDir, error: 'Boom', circuitOpen: true, turnIndex: 2, threadId: 't-err' });
    assert.strictEqual(errRes.phase, 'error');
    assert.strictEqual(errRes.circuitOpen, true);
    assert.strictEqual(errRes.result.error, 'Boom');

    const { budgetExceededNode } = require(path.join(REPO_ROOT, 'dist/src/mcp/langgraph/nodes/budget_exceeded'));
    const budgetRes = await budgetExceededNode({
      taskDir, projectPath: tmpRoot, sessionId: 'sess-b18', turnTokensUsed: 9000,
      tokenBudget: 8192, resumeNode: 'node_execute', phase: 'execute', threadId: 't-budget'
    });
    assert.strictEqual(budgetRes.budgetExceeded, true);
    assert.strictEqual(budgetRes.result.status, 'paused_budget_exceeded');

    const { remediateNode } = require(path.join(REPO_ROOT, 'dist/src/mcp/langgraph/nodes/remediate'));
    const remRes = await remediateNode({ taskDir, client: 'codex' }, { configurable: { thread_id: 't-rem-1' } });
    assert.strictEqual(remRes.phase, 'execute');
    assert.strictEqual(remRes.remediationCount, 1);
    const taskDirTrip = path.join(tmpRoot, 'task-trip');
    fs.mkdirSync(taskDirTrip, { recursive: true });
    fs.writeFileSync(path.join(taskDirTrip, 'status.json'), JSON.stringify({ slop_cycles: 6, tasks: [] }), 'utf8');
    const trippedRes = await remediateNode({ taskDir: taskDirTrip, client: 'codex' }, { configurable: { thread_id: 't-rem-2' } });
    assert.strictEqual(trippedRes.phase, 'error');
    assert.strictEqual(trippedRes.circuitOpen, true);

    const { completeNode } = require(path.join(REPO_ROOT, 'dist/src/mcp/langgraph/nodes/complete'));
    const compRes = await completeNode({ taskDir, threadId: 't-done', client: 'codex', tokensUsed: 120 });
    assert.strictEqual(compRes.phase, 'done');
    assert.strictEqual(compRes.result.status, 'completed');

    const docEngine = require(path.join(REPO_ROOT, 'dist/src/workflow/tokubetsu-scribe/document_engine'));
    for (const fn of ['documentCreate', 'spreadsheetCreate', 'presentationCreate', 'diagramCreate', 'diagramExport', 'buildMermaid', 'animationExport', 'validateAnimatedWebP']) {
      assert.strictEqual(typeof docEngine[fn], 'function');
    }
    const svgOut = path.join(outDir, 'arch.svg');
    const diagRes = await docEngine.diagramCreate({
      output_path: svgOut, title: 'Batch 18 Topology',
      nodes: [{ id: 'a', label: 'Client' }, { id: 'b', label: 'Server' }],
      edges: [{ from: 'a', to: 'b', label: 'RPC' }],
      groups: [{ id: 'g1', label: 'Core', nodes: ['a', 'b'] }]
    });
    assert.strictEqual(diagRes.success, true);
    assert.ok(fs.readFileSync(svgOut, 'utf8').includes('Batch 18 Topology'));
    assert.strictEqual((await docEngine.diagramExport({ nodes: [] })).success, false);

    const wch = require(path.join(REPO_ROOT, 'dist/src/mcp/workflow_completion_helpers'));
    assert.strictEqual(wch.checkAiSlopGate({ slopResult: { score: 100, findingsCount: 0, passed: true }, reviewData: {}, status: {} }).aiSlopOk, true);
    assert.strictEqual(wch.checkSecurityReview({ reviewData: { security_reviewed: true, rollback_reviewed: true, findings: [] } }).securityVerified, true);
    assert.strictEqual(wch.calculateMechanicalConfidence({
      aiSlopOk: true, socketOk: true, akatsukiOk: true, evidencePct: 100,
      securityVerified: true, rollbackVerified: true, reviewFindings: [], reviewData: { confidence: 99 }
    }), 99);
    assert.strictEqual(wch.evaluateTaskEvidence([{ id: '1', status: 'completed', validation: ['ok'] }]).ok, true);
    const reportFile = wch.writeFinalReport({
      resolvedTaskDir: taskDir, reviewGateBlock: 'GATE\n', prompt: 'Test prompt',
      tasks: [{ id: '1', agent: 'anbu', task: 'Do work', result: 'Done' }], status: {}
    });
    assert.ok(fs.existsSync(reportFile));
    wch.sendTelegramCompletion({ rootId: 't-b18', confidenceVal: 100, uniqueFiles: ['a.ts'], taskSummaryText: 'ok' });

    const picker = require(path.join(REPO_ROOT, 'dist/src/mcp/hitl_picker'));
    const { ensurePickerServer } = require(path.join(REPO_ROOT, 'dist/src/mcp/hitl_picker_server'));
    assert.strictEqual(ensurePickerServer({ port: 80 }), null);
    assert.strictEqual(picker.resolvePickerBinding('omp').transport, 'native_tool');
    assert.strictEqual(picker.resolvePickerBinding('cursor').transport, 'chat_choice');
    const sig = picker.signTaskDir(taskDir, 'secret-b18');
    assert.ok(sig && picker.verifyTaskDirSignature(taskDir, sig, ['old', 'secret-b18']));
    const html = picker.renderPickerPage({ gate_name: 'Gate 1', question: 'Approve?', options: [{ label: 'Approve', accepts_text: true }] }, { taskDir, signature: sig });
    assert.ok(html.includes('Submit verdict'));
    fs.writeFileSync(path.join(konohaDir, 'web_token'), 'secret-token-b18\n', 'utf8');
    const activePicker = ensurePickerServer({ port: 0, host: '127.0.0.1' });
    assert.ok(activePicker && typeof activePicker.close === 'function');
    cleanups.push(() => new Promise<void>((resolve) => activePicker.close(() => resolve())));

    const recon = require(path.join(REPO_ROOT, 'dist/src/workflow/akatsuki/recon'));
    assert.ok(Array.isArray(recon.STANDARD_ATTACK_METHODS) && recon.STANDARD_ATTACK_METHODS.length >= 6);
    const directive = recon.buildReconDirective({ scope: 'api.local', task: 'Audit auth' });
    assert.strictEqual(directive.phase, 'reconnaissance');
    assert.ok(directive.chunin_task.includes('api.local'));
    assert.ok(Array.isArray(recon.gatherKnowledge(['pentest'], { projectPath: tmpRoot, dbPath })));
  });
}

/** Run Core TS Batch 19 checks: baseline/savings, code_intel tools, bridge server/adapters/anthropic, mcp client managers. */
async function runBatch19() {
  await withBatchIsolation('konoha-b19-', async (tmpRoot, cleanups) => {
    const homeDir = path.join(tmpRoot, 'home');
    const konohaDir = path.join(homeDir, '.konoha');
    const repoDir = path.join(tmpRoot, 'repo');
    fs.mkdirSync(konohaDir, { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });

    const dbPath = path.join(konohaDir, 'konoha.db');
    setProcessHome(homeDir);
    process.env.KONOHA_DB_PATH = dbPath;

    const db = require(path.join(REPO_ROOT, 'dist/src/db'));
    const conn = db.getConnection(dbPath);
    db.setupSchema(conn);
    conn.close();

    const sampleFile = path.join(repoDir, 'src', 'sample.js');
    fs.writeFileSync(sampleFile, 'function helloWidget(x) { return x + 1; }\nmodule.exports = { helloWidget };\n', 'utf8');
    const router = require(path.join(REPO_ROOT, 'dist/src/file_tools_router'));
    const runtimeState = require(path.join(REPO_ROOT, 'dist/src/mcp/runtime_state'));
    const prevWs = runtimeState.getWorkspaceRoot();
    router.setWorkspaceRoot(repoDir);
    cleanups.push(() => router.setWorkspaceRoot(prevWs));

    const baseline = require(path.join(REPO_ROOT, 'dist/src/file_tools_savings_baseline'));
    assert.ok(baseline.getBaselineBytesForTool('read_file_head', { path: sampleFile }) > 0);
    assert.strictEqual(baseline.getBaselineBytesForTool('read_file_head', {}), 0);

    const logger = require(path.join(REPO_ROOT, 'dist/src/tools_savings_logger'));
    assert.ok(logger.log('read_file_head', JSON.stringify({ path: sampleFile }), 12, { client: 'codex' }));
    assert.strictEqual(typeof logger.pruneToolCalls(90, dbPath).deleted, 'number');

    const ciTools = require(path.join(REPO_ROOT, 'dist/src/code_intel/tools'));
    assert.strictEqual(ciTools.code_index({ root: repoDir, embed: false }).files, 1);
    assert.ok(ciTools.code_symbol({ root: repoDir, name: 'helloWidget' }).symbols.length >= 1);
    assert.strictEqual(ciTools.code_status({ root: repoDir }).roots.length, 1);

    const bridgeServer = require(path.join(REPO_ROOT, 'dist/src/bridge/server'));
    assert.strictEqual(bridgeServer.isLocalhostOrigin('http://localhost:3000'), true);
    assert.strictEqual(bridgeServer.isLocalhostOrigin('https://evil.example.com'), false);

    const bridgeCtx = require(path.join(REPO_ROOT, 'dist/src/bridge/context')).createContext();
    const activeCtx = { ...bridgeCtx, bridgeConfig: { port: 19881 }, chatRequestsInFlight: 0, MAX_CONCURRENT_REQUESTS: 4 };
    cleanups.push(async () => {
      if (activeCtx.server) await bridgeServer.stopServer(activeCtx);
    });
    await bridgeServer.startServer(activeCtx);
    assert.ok(activeCtx.server && activeCtx.server.listening);
    await bridgeServer.stopServer(activeCtx);

    const bridgeMgr = require(path.join(REPO_ROOT, 'dist/src/bridge/manager'));
    assert.strictEqual(bridgeMgr.isGatewayRunning(), false);
    assert.strictEqual(bridgeMgr.isBridgeRunning('missing'), false);

    const adapters = require(path.join(REPO_ROOT, 'dist/src/bridge/gateway_adapters'));
    assert.strictEqual(adapters.anthropicMessagesToOpenAi('Sys prompt', [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]).length, 2);
    assert.strictEqual(adapters.completeAnthropicUsage({ usage: { prompt_tokens: 3, completion_tokens: 4 } }).input_tokens, 3);
    assert.strictEqual(adapters.completeAnthropicUsage({ usage: {} }), null);

    const anthropicHandler = require(path.join(REPO_ROOT, 'dist/src/bridge/handlers/anthropic'));
    let sentStatus = 0;
    const fakeReq = { on: (ev: string, cb: () => void) => { if (ev === 'end') cb(); }, destroy: () => {} };
    const fakeRes = { setHeader: () => {}, writeHead: (code: number) => { sentStatus = code; }, end: () => {} };
    await anthropicHandler.handleCountTokens(bridgeCtx, fakeReq, fakeRes);
    assert.strictEqual(sentStatus, 200);

    const common = require(path.join(REPO_ROOT, 'dist/src/mcp_clients/common'));
    assert.strictEqual(common.validateAgentName('anbu', path.join(homeDir, '.claude', 'agents')), true);
    assert.strictEqual(common.isWildcardGrant('mcp__konoha__*'), true);
    assert.strictEqual(common.isWildcardGrant('mcp__konoha__sannin'), false);

    const claudeFiles = require(path.join(REPO_ROOT, 'dist/src/mcp_clients/claude_agent_files'));
    const md = claudeFiles.generateClaudeCodeSubagent({ name: 'genin', purpose: 'Explore repo', instructions: 'Read carefully.', skills: ['genin-skill'] });
    assert.ok(md.includes('generated_by: konoha') && md.includes('mcp__konoha__get_skill'));

    const claudeHooks = require(path.join(REPO_ROOT, 'dist/src/mcp_clients/claude_code_hooks'));
    assert.ok(claudeHooks.buildClaudeCodeBashGuardSource().includes('checkCommandGuardrails'));

    const cmdCode = require(path.join(REPO_ROOT, 'dist/src/mcp_clients/command_code'));
    const fakeServerPath = path.join(konohaDir, 'server.js');
    fs.writeFileSync(fakeServerPath, '// mock server\n', 'utf8');
    assert.strictEqual(cmdCode.registerCommandCodeGlobalMcp('python3', fakeServerPath, true, { home: homeDir }), true);
    assert.strictEqual(cmdCode.registerCommandCodePermissions(true, { home: homeDir }), true);
    assert.strictEqual(cmdCode.registerCommandCodeNativeBlocker(true, { home: homeDir }).ok, true);
  });
}

function checkExportsPresent(mod: Record<string, unknown>, expectedKeys: string[], label: string) {
  for (const key of expectedKeys) {
    assert.ok(key in mod, `${label} missing export "${key}"`);
  }
}

/** Run Core TS Batch 20 checks: akatsuki lab/workflows/report, skill_guardian, advisor_monitor. */
async function runBatch20() {
  await withBatchIsolation('konoha_batch20_', async (tmpDir) => {
    process.env.KONOHA_LAB_DB_ROOT = path.join(tmpDir, 'lab-root');

    const labDb = require(path.join(REPO_ROOT, 'dist/src/workflow/akatsuki/lab_db'));
    const labAudit = require(path.join(REPO_ROOT, 'dist/src/workflow/akatsuki/lab_audit'));
    const lab = require(path.join(REPO_ROOT, 'dist/src/workflow/akatsuki/lab'));
    const toolReg = require(path.join(REPO_ROOT, 'dist/src/workflow/akatsuki/tool_registry'));
    const initMod = require(path.join(REPO_ROOT, 'dist/src/workflow/akatsuki/init'));
    const reportMod = require(path.join(REPO_ROOT, 'dist/src/workflow/akatsuki/report'));
    const blueMod = require(path.join(REPO_ROOT, 'dist/src/workflow/akatsuki/blue_workflows'));
    const workflows = require(path.join(REPO_ROOT, 'dist/src/workflow/akatsuki/workflows'));
    const skillGuardian = require(path.join(REPO_ROOT, 'dist/src/workflow/kage-reviewer/skill_guardian'));
    const advisorMonitor = require(path.join(REPO_ROOT, 'dist/src/workflow/kage-reviewer/advisor_monitor'));

    checkExportsPresent(labDb, ['LAB_DB_ENV', 'getLabDbPath', 'openLabDb', 'openLabAuditConnection', 'closeLabDb', 'setupLabSchema', 'purgeLabDb', 'recordRedSkillAudit'], 'akatsuki/lab_db');
    checkExportsPresent(labAudit, ['auditRedSkill'], 'akatsuki/lab_audit');
    checkExportsPresent(lab, ['DEFAULT_LAB_NAME', 'getRequiredEngine', 'detectEngines', 'validateLabPrerequisites', 'executeInLab', 'teardownLab', 'provisionLab', 'stopLab'], 'akatsuki/lab');
    checkExportsPresent(toolReg, ['CURATED_TOOL_REGISTRY', 'VALID_CATEGORIES', 'VALID_SAFETY_CLASSES', 'validateCustomToolProfile', 'getToolProfile', 'listSupportedTools', 'planToolExecution', 'buildPhaseCommand'], 'akatsuki/tool_registry');
    checkExportsPresent(initMod, ['loadKaliToolsCatalog', 'listKaliTools', 'listCustomTools', 'addTool', 'removeTool', 'getToolStatus', 'installToolset', 'initLab'], 'akatsuki/init');
    checkExportsPresent(reportMod, ['buildRedTeamReportModel', 'generateRedTeamReportPdf'], 'akatsuki/report');
    checkExportsPresent(blueMod, ['runBlueTeamWorkflow'], 'akatsuki/blue_workflows');
    checkExportsPresent(workflows, ['validateAuthorization', 'runBlueTeamWorkflow', 'runRedTeamWorkflow', 'runAkatsukiFinalGate', 'dispatchAkatsuki', 'isSecurityApplicable'], 'akatsuki/workflows');
    checkExportsPresent(skillGuardian, ['GUARDIAN_THRESHOLD', 'DANGEROUS_PATTERNS', 'scanSkillDirectory', 'installSkillWithGuardian', 'validateSkillSourceTarget', 'buildSanitizedEnvironment'], 'kage-reviewer/skill_guardian');
    checkExportsPresent(advisorMonitor, ['MAX_ADVISOR_TURN_TOKENS', 'evaluateWorkerTurn', 'evaluateWorkerTurnAsync', 'buildAdvisorCoreCharter', 'superviseLifecycleStage'], 'kage-reviewer/advisor_monitor');

    const catalog = initMod.loadKaliToolsCatalog();
    assert.ok(Array.isArray(catalog) && catalog.length >= 360, `Kali catalog must load from dist/ (got ${catalog.length})`);

    const conn = labDb.openLabDb();
    assert.strictEqual(labAudit.auditRedSkill({ skillName: 'akatsuki-skill', agentName: 'genin', decision: 'denied', code: 'DENIED', reason: 'test' }, { labConn: conn }), true);
    labDb.closeLabDb(conn);
    labDb.purgeLabDb();

    const cleanDir = path.join(tmpDir, 'clean-skill');
    fs.mkdirSync(cleanDir, { recursive: true });
    fs.writeFileSync(path.join(cleanDir, 'SKILL.md'), '# Clean Skill\nSafe content.\n', 'utf8');
    assert.strictEqual(skillGuardian.scanSkillDirectory(cleanDir, 'clean-skill').verdict, 'allow');
    assert.strictEqual(blueMod.runBlueTeamWorkflow({ projectPath: tmpDir, target_skill_dir: cleanDir }).gate_decision, 'passed');

    const pdfOut = path.join(tmpDir, 'test_report.pdf');
    assert.strictEqual((await reportMod.generateRedTeamReportPdf({ scope: 'local-repository', gate_decision: 'passed', cleanup_confirmed: true }, { output_path: pdfOut })).ok, true);
    assert.ok(fs.existsSync(pdfOut));
    assert.strictEqual(workflows.runRedTeamWorkflow({ scope: 'localhost', authorized: true }, { agentName: 'genin' }).gate_decision, 'blocked');

    const charter = advisorMonitor.buildAdvisorCoreCharter({ stage: 'execution' });
    assert.ok(charter.tokens_used > 0 && charter.tokens_used <= 8192);
    assert.strictEqual(advisorMonitor.superviseLifecycleStage('review', {
      status: { prompt: 'Ship feature', tasks: [{ id: 't1', status: 'completed' }], ai_slop_findings: 0, ai_slop_clean: true }
    }).approved, true);
  });
}

/** Run Core TS Batches 21 through 24 checks: 3D/Yamanaka, queue/telegram/workflow/pi, workflow gates, client managers. */
function runBatches21To24() {
  const specs21: Array<[string, string[]]> = [
    ['doctor_3d', ['check3DToolchain', 'record3DChecks', 'get3DStatus']],
    ['mcp/structured_judgment', ['judgeRoute', 'judgeDrift', 'clearJudgmentCache', 'SJ_AMBIGUITY_MARGIN']],
    ['mcp/three_asset/db_3d_quality_ladder', ['QUALITY_LADDER_MIGRATION_ID', 'applyQualityLadderMigration']],
    ['mcp/three_asset/db_3d_schema', ['MIGRATION_ID', 'runGate1PreCheckAudit', 'verifyAndApplyCanonicalSchema', 'applyQualityLadderMigration', 'createJobRecord', 'promoteAssetTransaction']],
    ['mcp/three_asset/db_3d_promotion', ['executePromotion']],
    ['mcp/three_asset/storage_manager', ['getOutputRoot', 'initJobDirectories', 'promoteStagingToAsset', 'resolveSafeAssetDownloadPath', 'recoverOrphanedJobs']],
    ['mcp/three_asset/model_router_chat', ['sendChatMessage']],
    ['mcp/three_asset/model_router', ['resolveStageModels', 'resolve9RouterBaseUrl', 'normalizeModelId', 'resolveInherited3DModel', 'resolveChatTargets', 'sendChatMessage']],
    ['mcp/three_asset/spec_brief', ['alignSpecToBriefRatio', 'PROMPT_CACHE_KEY', 'generateObjectBrief', 'critiqueRender']],
    ['mcp/three_asset/vision_spec_helpers', ['structuralJsonToSpec', 'normalizeSpecNodeMaterials', 'specFromBriefComponents']],
    ['mcp/three_asset/vision_spec', ['DSL_SYSTEM_PROMPT', 'parseDslOrJson', 'generateSceneSpecFromImage', 'generateSceneSpecFromPrompt', 'enrichSynthesizedSpec']],
    ['mcp/three_asset/index', ['resolveOutputDirectory', 'generate3DAsset', 'getThree']],
    ['workflow/yamanaka/asset_reference_stage', ['validateAssetReference', 'nodeAssetReferences']],
    ['workflow/yamanaka/image_search_stage', ['nodeImageSearch', 'buildImageQueries', 'normalizeSources', 'formatReferenceContext']],
    ['workflow/yamanaka/brief_stage', ['nodeObjectBrief']],
    ['workflow/yamanaka/inspect_stage', ['deriveCodeScore', 'nodeInspect', 'nodeFix', 'routeInspection']],
    ['workflow/yamanaka/refine_stage', ['REFINE_SOURCE_MODE', 'nodeRefineRequest', 'resolveParentSpec', 'applyRefineIntent', 'compareSpecStructure']],
    ['workflow/yamanaka/synthesize_stage', ['nodeSynthesizeDsl']],
    ['workflow/yamanaka/graph_nodes', ['nodeInit', 'applyProfileWithoutPadding', 'loadRefineParentRows']],
    ['workflow/yamanaka/graph', ['buildYamanaka3DGraph', 'runYamanaka3DGraph', 'nodeValidatePre', 'nodeValidatePost', 'nodeRepair']],
    ['workflow/yamanaka/workflows', ['dispatchYamanakaWorkflow', 'runYamanaka3DGraph']]
  ];
  for (const [modRel, expectedKeys] of specs21) {
    const distMod = assertPureTsCompiled(modRel);
    for (const key of expectedKeys) assert.ok(distMod[key] !== undefined, `missing export dist/src/${modRel}.${key}`);
  }
  const visionSpec = require(path.join(REPO_ROOT, 'dist/src/mcp/three_asset/vision_spec'));
  assert.ok(visionSpec.DSL_SYSTEM_PROMPT.includes('KONOHA 3D DSL'), 'DSL skill markdown must be loaded into prompt');
  assert.deepStrictEqual(require(path.join(REPO_ROOT, 'dist/src/workflow/yamanaka/image_search_stage')).buildImageQueries({ prompt: 'ceramic teapot' }), [
    'ceramic teapot reference images 2d', 'ceramic teapot concept art reference'
  ]);
  assert.strictEqual(typeof require(path.join(REPO_ROOT, 'dist/src/mcp/structured_judgment')).clearJudgmentCache, 'function');

  const countSpecs: Array<[string, number | null]> = [
    ['queue/worker', 12], ['telegram/session_manager', 14], ['mcp/workflow_dispatch', 4],
    ['mcp/sannin_keyword_scoring', 6], ['mcp/langgraph/nodes/execute', null], ['pi_manager', 27], ['pi_workflow_mandate', null],
    ['mcp/workflow_runner', 13], ['mcp/workflow_completion', 4], ['mcp/workflow_gates', 16],
    ['mcp/workflow_sannin_dispatch', 5], ['mcp/workflow', 44], ['workflow/kage-reviewer/sdlc_manager', 28], ['mcp/memory_reporting', 14],
    ['codex_manager', 16], ['codex_manager_helpers', null], ['opencode_manager', 10],
    ['omp_manager', 22], ['mcp_clients_manager', 37], ['mcp_clients/claude_code', 19], ['antigravity_manager', 16]
  ];
  for (const [modRel, expectedKeyCount] of countSpecs) {
    const distMod = assertPureTsCompiled(modRel);
    const distKeys = Object.keys(distMod).sort();
    if (expectedKeyCount !== null) assert.strictEqual(distKeys.length, expectedKeyCount, `${modRel} export key count drifted`);
  }

  const mandate = require(path.join(REPO_ROOT, 'dist', 'src', 'pi_workflow_mandate'));
  assert.ok(mandate.buildPiWorkflowAddendum().includes('Project-Specific Design Mandate'), 'addendum must carry the design mandate');
  require(path.join(REPO_ROOT, 'dist', 'src', 'mcp_clients', 'claude_code'));
  const claudeCodeSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/mcp_clients/claude_code.ts'), 'utf8');
  assert.ok(claudeCodeSrc.includes('canonical_agents') || claudeCodeSrc.includes('getCanonicalAgentNames'), 'claude_code must derive the roster from the canonical source');
}

module.exports = { runBatch18, runBatch19, runBatch20, runBatches21To24 };
