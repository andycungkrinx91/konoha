'use strict';

/**
 * Core TS batch behavioral checks — Part 8 (Batches 15, 16, and 17).
 */

const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {
  REPO_ROOT,
  assertPureTsCompiled,
  withBatchIsolation,
  makeHomeEnv,
  setProcessHome
} = require('./core_ts_batch_shared.ts');

/** Run Core TS Batch 15 checks: hook scripts, workflow_common, sdlc_manager, skills boundary, anti_slop, asset_reference_stage. */
async function runBatch15() {
  const hookScripts = new Set(['antigravity_tool_sanitize_hook', 'cursor_bootstrap', 'prompt_hook']);
  for (const modRel of [
    'antigravity_tool_sanitize_hook', 'cursor_bootstrap', 'prompt_hook', 'aislop_config_optional',
    'mcp/workflow_common', 'mcp/skills_common', 'mcp/skills_search', 'mcp/skills_retrieval',
    'mcp/skills', 'mcp/anti_slop', 'workflow/kage-reviewer/sdlc_manager', 'workflow/yamanaka/asset_reference_stage'
  ]) {
    assertPureTsCompiled(modRel, { allowEmptyKeys: hookScripts.has(modRel) });
  }

  await withBatchIsolation('konoha-b15-', async (tmpRoot) => {
    const db = require(path.join(REPO_ROOT, 'dist/src/db'));
    const testDbPath = path.join(tmpRoot, '.konoha', 'konoha.db');
    fs.mkdirSync(path.dirname(testDbPath), { recursive: true });
    setProcessHome(tmpRoot);
    process.env.KONOHA_DB_PATH = testDbPath;
    process.env.KONOHA_TMP_ROOT = path.join(tmpRoot, 'tmp');
    process.env.KONOHA_WORKSPACE = tmpRoot;
    db.DB_PATH = testDbPath;

    const sanitizeRes = spawnSync(process.execPath, [path.join(REPO_ROOT, 'dist', 'src', 'antigravity_tool_sanitize_hook.js')], {
      input: JSON.stringify({ prompt: '/konoha status', toolCall: { name: 'view_file', args: { Path: '/tmp/foo.js' } } }),
      env: makeHomeEnv(tmpRoot),
      encoding: 'utf8'
    });
    assert.strictEqual(sanitizeRes.status, 0);
    assert.strictEqual(JSON.parse(sanitizeRes.stdout.trim()).decision, 'deny');

    const promptRes = spawnSync(process.execPath, [path.join(REPO_ROOT, 'dist', 'src', 'prompt_hook.js')], {
      input: JSON.stringify({ prompt: 'normal non-konoha message' }),
      env: makeHomeEnv(tmpRoot),
      encoding: 'utf8'
    });
    assert.strictEqual(promptRes.status, 0);

    const bootstrapRes = spawnSync(process.execPath, [path.join(REPO_ROOT, 'dist', 'src', 'cursor_bootstrap.js')], {
      input: '',
      env: makeHomeEnv(tmpRoot),
      encoding: 'utf8'
    });
    assert.strictEqual(bootstrapRes.status, 0);

    const wc = require(path.join(REPO_ROOT, 'dist/src/mcp/workflow_common'));
    assert.throws(() => wc.getResolvedTaskDir('../escape', tmpRoot), /escapes tasks root/);
    assert.throws(() => wc.getResolvedTaskDir('bad\0dir', tmpRoot), /null byte/);
    const parsedTasks = wc.workflowParseTasks('- [anbu]: Implement batch tests parallel_group:g1');
    assert.strictEqual(parsedTasks.length, 1);
    assert.strictEqual(parsedTasks[0].parallel_group, 'g1');
    assert.strictEqual(wc.isCleanValidation(['0 errors and 0 warnings'], false), true);
    assert.strictEqual(wc.isCleanValidation(['Fatal compiler error'], false), false);

    const sdlc = require(path.join(REPO_ROOT, 'dist/src/workflow/kage-reviewer/sdlc_manager'));
    const created = sdlc.createTask({ description: 'Batch 15 task', project_path: tmpRoot }, testDbPath);
    assert.ok(created && created.id);
    assert.strictEqual(sdlc.updateTask(created.id, { status: 'completed' }, testDbPath).status, 'completed');
    assert.strictEqual(sdlc.deleteTask(created.id, testDbPath), true);
    assert.throws(() => sdlc.setProjectSdlcConfig('', {}, testDbPath), /Project path is required/);

    const skills = require(path.join(REPO_ROOT, 'dist/src/mcp/skills'));
    const skillsCommon = require(path.join(REPO_ROOT, 'dist/src/mcp/skills_common'));
    assert.strictEqual(skillsCommon.validateSkillPath('../secret').error, 'invalid_skill_path');
    assert.strictEqual(skillsCommon.normalizeLegacySkillName('deep-code-explorer/ref'), 'genin-skill/ref');

    const skillDir = path.join(tmpRoot, '.agents', 'skills', 'demo-b15');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: demo-b15\ndescription: Demo B15\n---\n# Demo\nUse deterministic checks.\n');
    assert.ok(JSON.parse(skills.findSkill('demo-b15', 3)).found >= 1);
    assert.ok(JSON.parse(skills.getSkill('demo-b15')).content.includes('deterministic checks'));
    assert.strictEqual(JSON.parse(skills.getSkill('akatsuki-skill', 'anbu')).code, 'SKILL_AUTHORIZATION_DENIED');

    const antiSlop = require(path.join(REPO_ROOT, 'dist/src/mcp/anti_slop'));
    const badScan = antiSlop.executeAislopScan(tmpRoot, {
      mockOutput: JSON.stringify({ score: 85, diagnostics: [{ rule: 'test', severity: 'warning', message: 'warn' }] })
    });
    assert.strictEqual(badScan.pass, false);
    const badFile = path.join(tmpRoot, 'stub.js');
    fs.writeFileSync(badFile, `${'// TO'}${'DO implement this handler\n'}`);
    assert.strictEqual(JSON.parse(antiSlop.runAntiSlopAudit({ project_path: tmpRoot, files: [badFile] })).clean, false);

    const assets = require(path.join(REPO_ROOT, 'dist/src/workflow/yamanaka/asset_reference_stage'));
    const valid = assets.validateAssetReference({
      role: 'mallard_ref', title: 'Mallard', creator: 'Photo Artist',
      sourceUrl: 'https://example.org/mallard', assetUrl: 'https://example.org/mallard.jpg',
      license: 'CC0', editable: true, suitability: 'Clean side profile photograph suitable for color palette reference.'
    });
    assert.strictEqual(valid.ok, true);
    const rejectedNd = assets.validateAssetReference({
      role: 'nd_ref', title: 'ND Asset', creator: 'Creator',
      sourceUrl: 'https://example.org/a', assetUrl: 'https://example.org/a.jpg',
      license: 'CC BY-ND 4.0', editable: true, suitability: 'High resolution photo of subject for visual reference.'
    });
    assert.strictEqual(rejectedNd.ok, false);
  });
}

/** Run Core TS Batch 16 checks: detectors, web_search, build_spec, shared_context, memory stores, todo_sync, chunin_knowledge, qa_retention. */
async function runBatch16() {
  for (const modRel of [
    'mcp/ai_detector', 'mcp/docs_ai_detector', 'mcp/web_search', 'mcp/build_spec_common',
    'mcp/build_spec_source', 'mcp/build_spec', 'mcp/shared_context', 'mcp/memory_project_store',
    'mcp/persona_memory_dispatch', 'mcp/todo_walkthrough_sync', 'workflow/chunin-intel/chunin_knowledge',
    'workflow/qa-automation/qa_retention'
  ]) {
    assertPureTsCompiled(modRel);
  }

  await withBatchIsolation('konoha-b16-', async (tmpRoot) => {
    const db = require(path.join(REPO_ROOT, 'dist/src/db'));
    const runtimeState = require(path.join(REPO_ROOT, 'dist/src/mcp/runtime_state'));
    const testDbPath = path.join(tmpRoot, '.konoha', 'konoha.db');
    fs.mkdirSync(path.dirname(testDbPath), { recursive: true });
    setProcessHome(tmpRoot);
    process.env.KONOHA_DB_PATH = testDbPath;
    db.DB_PATH = testDbPath;
    runtimeState.setWorkspaceRoot(tmpRoot);

    const conn = db.getConnection(testDbPath, false);
    db.setupSchema(conn);
    conn.close();

    const aiDet = require(path.join(REPO_ROOT, 'dist/src/mcp/ai_detector'));
    assert.strictEqual(aiDet.runWebsiteAiDetectorSync('https://example.com'), null);
    assert.ok(JSON.parse(await aiDet.runWebsiteAiDetector('')).error);
    const siteDir = path.join(tmpRoot, 'site');
    fs.mkdirSync(siteDir, { recursive: true });
    fs.writeFileSync(path.join(siteDir, 'index.html'), '<html><body><main>Hello</main></body></html>');
    assert.strictEqual(typeof JSON.parse(aiDet.runWebsiteAiDetectorSync(siteDir)).score, 'number');

    const docsDet = require(path.join(REPO_ROOT, 'dist/src/mcp/docs_ai_detector'));
    assert.ok(JSON.parse(docsDet.runDocsAiDetector('')).error);
    const mdPath = path.join(tmpRoot, 'note.md');
    fs.writeFileSync(mdPath, '# Engineering Note\n\nConcrete measured latency was 12ms across 4 nodes.\n');
    assert.strictEqual(typeof JSON.parse(docsDet.runDocsAiDetectorSync(mdPath)).score, 'number');

    const webSearch = require(path.join(REPO_ROOT, 'dist/src/mcp/web_search'));
    assert.strictEqual(JSON.parse(await webSearch.runWebSearch('')).status, 'error');

    const buildSpec = require(path.join(REPO_ROOT, 'dist/src/mcp/build_spec'));
    assert.throws(() => buildSpec.validateBuildInput('../bad', 'desc', 'nextjs'), /name must contain/);
    assert.throws(() => buildSpec.validateBuildInput('good-app', 'desc', 'unknownfw'), /framework must be one of/);
    assert.throws(() => buildSpec.resolveBuildSourceDir('/etc'), /outside workspace/);
    const textRes = JSON.parse(buildSpec.buildFromText('demo-site', 'Developer infrastructure docs portal', 'sveltekit'));
    assert.strictEqual(textRes.status, 'success');
    assert.strictEqual(textRes.framework, 'sveltekit');
    assert.ok(textRes.directives.some((d: string) => d.includes('Build by konoha')));

    fs.writeFileSync(path.join(siteDir, 'app.svelte'), '<script>let count = $state(0);</script>');
    const srcRes = JSON.parse(buildSpec.buildFromSource('demo-src', siteDir, 'sveltekit'));
    assert.strictEqual(srcRes.status, 'success');
    assert.strictEqual(srcRes.source_fidelity, true);

    const sharedCtx = require(path.join(REPO_ROOT, 'dist/src/mcp/shared_context'));
    const savedFindingId = sharedCtx.recordFinding({
      agent: 'genin', taskId: 'task-b16', status: 'completed',
      summary: 'Mapped routes and schema tables cleanly', filesModified: ['src/db.ts'],
      projectPath: tmpRoot, sessionId: 'sess-b16'
    });
    assert.ok(savedFindingId);
    const findings = sharedCtx.readSharedContext({ taskId: 'task-b16', excludeAgent: 'anbu', projectPath: tmpRoot, sessionId: 'sess-b16' });
    assert.strictEqual(findings.length, 1);
    assert.ok(sharedCtx.formatSharedContextBlock(findings).includes('@genin'));

    const projectStore = require(path.join(REPO_ROOT, 'dist/src/mcp/memory_project_store'));
    assert.strictEqual(JSON.parse(projectStore.saveProjectContext(tmpRoot, 'Konoha B16 context', null, 'sess-b16')).status, 'saved');
    assert.strictEqual(JSON.parse(projectStore.getProjectContext(tmpRoot, 'sess-b16')).status, 'ok');
    assert.strictEqual(JSON.parse(projectStore.queryProjectMemory('Konoha', tmpRoot, null, null, 5, 'sess-b16')).status, 'ok');

    const personaDispatch = require(path.join(REPO_ROOT, 'dist/src/mcp/persona_memory_dispatch'));
    const bound = (m: unknown) => (Array.isArray(m) ? m : []);
    const pmSaved = JSON.parse(personaDispatch.dispatchPersonaMemory('save_persona_memory', {
      agent_name: 'anbu', content: 'Always run build before shims', project_path: tmpRoot, session_id: 'sess-b16'
    }, 'anbu', bound));
    assert.strictEqual(pmSaved.status, 'saved');
    const pmList = JSON.parse(personaDispatch.dispatchPersonaMemory('list_persona_memories', {
      agent_name: 'anbu', project_path: tmpRoot, session_id: 'sess-b16'
    }, 'anbu', bound));
    assert.ok(pmList.count >= 1);
    assert.strictEqual(personaDispatch.dispatchPersonaMemory('unknown_tool', {}, 'anbu', bound), null);

    const todoSync = require(path.join(REPO_ROOT, 'dist/src/mcp/todo_walkthrough_sync'));
    const taskDir = path.join(tmpRoot, 'tasks', 'b16');
    const normalized = todoSync.normalizeTodoItems([{ id: 't1', task: 'Run build', status: 'spawn_pending' }]);
    assert.strictEqual(normalized[0].status, 'spawn_pending');
    const synced = todoSync.syncTodoAndWalkthrough({ phase: 'execute', plan_approved: true, tasks: normalized }, { client: 'codex', taskDir, syncDb: false });
    assert.ok(fs.existsSync(path.join(taskDir, 'TODO.md')));
    assert.strictEqual(synced.client_todo_directive.native_tool, 'update_plan');

    const chuninKnowledge = require(path.join(REPO_ROOT, 'dist/src/workflow/chunin-intel/chunin_knowledge'));
    assert.strictEqual(chuninKnowledge.saveChuninKnowledge({ content: '   ', dbPath: testDbPath }), null);
    const ckId = chuninKnowledge.saveChuninKnowledge({
      title: 'TS Node16 Exports', content: 'Use export { ... } for multi-export modules under Node16.',
      sourceUrls: ['https://www.typescriptlang.org/docs/'], projectPath: tmpRoot, sessionId: 'sess-b16', dbPath: testDbPath
    });
    assert.ok(ckId);
    assert.ok(chuninKnowledge.findSimilarChuninKnowledge({ query: 'Node16', projectPath: tmpRoot, sessionId: 'sess-b16', dbPath: testDbPath }).length >= 1);

    const qaRetention = require(path.join(REPO_ROOT, 'dist/src/workflow/qa-automation/qa_retention'));
    const qaBase = path.join(tmpRoot, '.konoha', 'tmp', 'qa');
    const oldRunDir = path.join(qaBase, 'qa-100-abcdef');
    const curRunDir = path.join(qaBase, 'qa-200-123456');
    fs.mkdirSync(oldRunDir, { recursive: true });
    fs.mkdirSync(curRunDir, { recursive: true });
    fs.utimesSync(oldRunDir, new Date(1000), new Date(1000));
    const ret = qaRetention.runQaRetention('qa-200-123456', { baseDir: qaBase, maxCount: 1, lookupAvailable: true, protectedRunIds: [] });
    assert.strictEqual(ret.kept, 1);
    assert.strictEqual(ret.pruned, 1);
  });
}

/** Run Core TS Batch 17 checks: code_intel retrieval/query/related, subagent_async, project_skill_generator, qa_tools, telegram session/notifier. */
async function runBatch17() {
  for (const modRel of [
    'code_intel/auto_index', 'code_intel/search_setup', 'code_intel/related', 'code_intel/impact',
    'code_intel/query', 'code_intel/genin_retrieval', 'mcp/memory_subagent_async',
    'workflow/jonin-builder/project_skill_generator', 'workflow/qa-automation/qa_tools',
    'telegram/session_commands', 'telegram/notifier'
  ]) {
    assertPureTsCompiled(modRel);
  }

  await withBatchIsolation('konoha-b17-', async (tmpRoot, cleanups) => {
    const testDbPath = path.join(tmpRoot, '.konoha', 'konoha.db');
    fs.mkdirSync(path.dirname(testDbPath), { recursive: true });
    setProcessHome(tmpRoot);
    process.env.KONOHA_DB_PATH = testDbPath;
    process.env.KONOHA_SEMANTIC_SEARCH = '0';
    process.env.KONOHA_AGENT = 'anbu';
    delete process.env.KONOHA_READONLY;

    const dbMod = require(path.join(REPO_ROOT, 'dist/src/db'));
    dbMod.DB_PATH = testDbPath;
    const conn = dbMod.getConnection(testDbPath, false);
    cleanups.push(() => { try { conn.close(); } catch { /* ignore */ } });
    dbMod.setupSchema(conn);

    const repoDir = path.join(tmpRoot, 'sample-repo');
    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'src', 'alpha.js'), 'function computeWidgetTotal(a, b) { return a + b; }\nmodule.exports = { computeWidgetTotal };\n');
    fs.writeFileSync(path.join(repoDir, 'src', 'beta.js'), 'const { computeWidgetTotal } = require("./alpha");\nfunction runBeta() { return computeWidgetTotal(1, 2); }\nmodule.exports = { runBeta };\n');

    const autoIndex = require(path.join(REPO_ROOT, 'dist/src/code_intel/auto_index'));
    assert.strictEqual(autoIndex.isUsableRoot({ status: 'fresh' }), true);
    assert.strictEqual(autoIndex.isUsableRoot({ status: 'stale', indexed_at: null }), false);
    assert.strictEqual(autoIndex.isUsableRoot({ status: 'stale', indexed_at: '2026-01-01' }), true);
    process.env.KONOHA_READONLY = '1';
    assert.strictEqual(autoIndex.ensureRootIndexed(conn, repoDir), null);
    delete process.env.KONOHA_READONLY;
    const rootRow = autoIndex.ensureRootIndexed(conn, repoDir);
    assert.ok(rootRow && rootRow.root_hash);
    assert.ok(autoIndex.describeMissingRoot(conn, '/missing/dir').includes('root not indexed'));

    const searchSetup = require(path.join(REPO_ROOT, 'dist/src/code_intel/search_setup'));
    const emptySetup = searchSetup.prepareSearchSetup({ query: '   ', conn }, 'disabled');
    assert.ok(emptySetup.earlyReturn && emptySetup.earlyReturn.total === 0);

    const query = require(path.join(REPO_ROOT, 'dist/src/code_intel/query'));
    assert.strictEqual(query.toFtsQuery('compute_widget!'), '"compute_widget"*');
    assert.ok(query.search({ conn, rootPath: repoDir, query: 'computeWidgetTotal' }).total >= 1);
    assert.ok((await query.searchAsync({ conn, rootPath: repoDir, query: 'computeWidgetTotal', semantic: false, rerank: false })).total >= 1);
    assert.ok(query.findSymbol({ conn, rootPath: repoDir, name: 'computeWidgetTotal' }).symbols.length >= 1);
    assert.ok(query.getContext({ conn, rootPath: repoDir, relPath: 'src/nope.js' }).error);
    assert.ok(query.getContext({ conn, rootPath: repoDir, relPath: 'src/alpha.js' }).text.includes('computeWidgetTotal'));
    assert.strictEqual(query.impact({ conn, rootPath: repoDir, name: 'computeWidgetTotal' }).name, 'computeWidgetTotal');

    const relatedMod = require(path.join(REPO_ROOT, 'dist/src/code_intel/related'));
    assert.ok(Array.isArray(relatedMod.related({ conn, rootPath: repoDir, file: 'src/alpha.js' }).related));
    assert.ok(Array.isArray((await relatedMod.relatedAsync({ conn, rootPath: repoDir, file: 'src/alpha.js', semantic: false, rerank: false })).related));
    assert.strictEqual(query.status({ conn, rootPath: repoDir }).roots.length, 1);

    const retrieval = require(path.join(REPO_ROOT, 'dist/src/code_intel/genin_retrieval'));
    assert.strictEqual(retrieval.retrieveUnifiedContextSync({ projectPath: '/' }).available, false);
    const retSync = retrieval.retrieveUnifiedContextSync({ conn, projectPath: repoDir, query: 'computeWidgetTotal', maxChars: 600, dbPath: testDbPath });
    assert.strictEqual(retSync.available, true);
    assert.ok(retSync.text.length <= 600);
    assert.strictEqual((await retrieval.retrieveUnifiedContextAsync({ conn, projectPath: repoDir, query: 'computeWidgetTotal', lsp: false, maxChars: 600, dbPath: testDbPath })).available, true);

    const subagentAsync = require(path.join(REPO_ROOT, 'dist/src/mcp/memory_subagent_async'));
    const badSubagent = JSON.parse(await subagentAsync.runMcpAgentAsync('genin', '', null, null, { projectPath: repoDir }));
    assert.strictEqual(badSubagent.status, 'error');
    assert.ok(badSubagent.error);
    const geninAsyncRes = JSON.parse(await subagentAsync.runMcpAgentAsync('genin', 'Inspect computeWidgetTotal behavior', null, null, { projectPath: repoDir }));
    assert.strictEqual(geninAsyncRes.agent, 'genin');
    assert.ok(typeof geninAsyncRes.instructions === 'string' || typeof geninAsyncRes.prompt === 'string');

    const psg = require(path.join(REPO_ROOT, 'dist/src/workflow/jonin-builder/project_skill_generator'));
    assert.strictEqual(psg.toProjectSlug('My Cool App!'), 'my-cool-app');
    const genSkill = psg.generateAndIndexProjectFrontendSkill({ projectPath: repoDir, projectName: 'sample-app', framework: 'sveltekit', autoIndex: false });
    assert.strictEqual(genSkill.status, 'generated');
    assert.ok(fs.readFileSync(genSkill.skill_path, 'utf8').includes('Build by konoha'));

    const qaTools = require(path.join(REPO_ROOT, 'dist/src/workflow/qa-automation/qa_tools'));
    assert.strictEqual(qaTools.qaE2eRun({ project_path: repoDir, mock_report: { errors: [{ message: 'Config syntax failure' }], suites: [] } }).status, 'error');
    assert.strictEqual(qaTools.qaE2eRun({ project_path: repoDir, mock_report: { suites: [{ file: 'tests/smoke.spec.js', specs: [{ title: 'home', tests: [{ status: 'expected', results: [{ duration: 12 }] }] }] }] } }).status, 'passed');
    assert.strictEqual(qaTools.cancelQaRun('missing-run').found, false);

    const sessCmds = require(path.join(REPO_ROOT, 'dist/src/telegram/session_commands'));
    assert.strictEqual(sessCmds.createSession('123', 'unknown', repoDir).success, false);
    assert.strictEqual(sessCmds.createSession('123', 'codex', tmpRoot, { canonicalMap: { codex: 'codex' } }).success, false);
    assert.ok(sessCmds.formatSessionList('123').includes('ACTIVE SESSIONS'));

    const notifier = require(path.join(REPO_ROOT, 'dist/src/telegram/notifier'));
    assert.ok(notifier.formatTaskReport({ title: 'Batch 17 Check', status: 'SUCCESS', slopFindings: 0 }).includes('[KONOHA TASK REPORT]'));
    const origSend = notifier.sendTelegramMessage;
    let captured: string | null = null;
    notifier.sendTelegramMessage = async (txt: string) => { captured = txt; return { ok: true }; };
    try {
      const sent = await notifier.sendTaskCompletedNotification({ title: 'Stubbed', taskId: 'b17-notify' });
      assert.strictEqual(sent.ok, true);
      assert.ok(captured && (captured as string).includes('Stubbed'));
    } finally {
      notifier.sendTelegramMessage = origSend;
    }
  });
}

module.exports = { runBatch15, runBatch16, runBatch17 };
