#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

async function runBatch16Tests() {
  console.log('Running test_core_ts_batch16.js...');

  const modules = [
    'mcp/ai_detector',
    'mcp/docs_ai_detector',
    'mcp/web_search',
    'mcp/build_spec_common',
    'mcp/build_spec_source',
    'mcp/build_spec',
    'mcp/shared_context',
    'mcp/memory_project_store',
    'mcp/persona_memory_dispatch',
    'mcp/todo_walkthrough_sync',
    'workflow/chunin-intel/chunin_knowledge',
    'workflow/qa-automation/qa_retention'
  ];

  for (const modRel of modules) {
    assert.ok(fs.existsSync(path.join(ROOT, 'src', `${modRel}.ts`)), `missing src/${modRel}.ts`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'src', `${modRel}.js`)), false, `unexpected shim src/${modRel}.js`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'dist', `${modRel}.js`)), false, `unexpected flat dist/${modRel}.js`);
    const compiledPath = path.join(ROOT, 'dist', 'src', `${modRel}.js`);
    assert.ok(fs.existsSync(compiledPath), `missing ${compiledPath}`);
    const loaded = require(compiledPath);
    assert.ok(Object.keys(loaded).length > 0, `empty exports for dist/src/${modRel}.js`);
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-b16-'));
  const prevHome = process.env.HOME;
  const prevDbPath = process.env.KONOHA_DB_PATH;
  const db = require('../dist/src/db');
  const runtimeState = require('../dist/src/mcp/runtime_state');
  const origDbPath = db.DB_PATH;
  const origWorkspace = runtimeState.getWorkspaceRoot();

  try {
    const testDbPath = path.join(tmpRoot, '.konoha', 'konoha.db');
    fs.mkdirSync(path.dirname(testDbPath), { recursive: true });
    process.env.HOME = tmpRoot;
    process.env.KONOHA_DB_PATH = testDbPath;
    db.DB_PATH = testDbPath;
    runtimeState.setWorkspaceRoot(tmpRoot);

    const conn = db.getConnection(testDbPath, false);
    db.setupSchema(conn);
    conn.close();

    // Detectors + web search validation
    const aiDet = require('../dist/src/mcp/ai_detector');
    assert.strictEqual(aiDet.runWebsiteAiDetectorSync('https://example.com'), null);
    const aiErr = JSON.parse(await aiDet.runWebsiteAiDetector(''));
    assert.ok(aiErr.error);

    const siteDir = path.join(tmpRoot, 'site');
    fs.mkdirSync(siteDir, { recursive: true });
    fs.writeFileSync(path.join(siteDir, 'index.html'), '<html><body><main>Hello</main></body></html>');
    const aiOk = JSON.parse(aiDet.runWebsiteAiDetectorSync(siteDir));
    assert.strictEqual(typeof aiOk.score, 'number');

    const docsDet = require('../dist/src/mcp/docs_ai_detector');
    assert.ok(JSON.parse(docsDet.runDocsAiDetector('')).error);
    const mdPath = path.join(tmpRoot, 'note.md');
    fs.writeFileSync(mdPath, '# Engineering Note\n\nConcrete measured latency was 12ms across 4 nodes.\n');
    assert.strictEqual(typeof JSON.parse(docsDet.runDocsAiDetectorSync(mdPath)).score, 'number');

    const webSearch = require('../dist/src/mcp/web_search');
    assert.strictEqual(JSON.parse(await webSearch.runWebSearch('')).status, 'error');

    // Build spec common, source, and text
    const buildSpec = require('../dist/src/mcp/build_spec');
    assert.throws(() => buildSpec.validateBuildInput('../bad', 'desc', 'nextjs'), /name must contain/);
    assert.throws(() => buildSpec.validateBuildInput('good-app', 'desc', 'unknownfw'), /framework must be one of/);
    assert.throws(() => buildSpec.resolveBuildSourceDir('/etc'), /outside workspace/);

    const textRes = JSON.parse(buildSpec.buildFromText('demo-site', 'Developer infrastructure docs portal', 'sveltekit'));
    assert.strictEqual(textRes.status, 'success');
    assert.strictEqual(textRes.framework, 'sveltekit');
    assert.ok(textRes.directives.some((d) => d.includes('Build by konoha')));

    fs.writeFileSync(path.join(siteDir, 'app.svelte'), '<script>let count = $state(0);</script>');
    const srcRes = JSON.parse(buildSpec.buildFromSource('demo-src', siteDir, 'sveltekit'));
    assert.strictEqual(srcRes.status, 'success');
    assert.strictEqual(srcRes.source_fidelity, true);

    // Shared context + project store + persona dispatch
    const sharedCtx = require('../dist/src/mcp/shared_context');
    const savedFindingId = sharedCtx.recordFinding({
      agent: 'genin',
      taskId: 'task-b16',
      status: 'completed',
      summary: 'Mapped routes and schema tables cleanly',
      filesModified: ['src/db.ts'],
      projectPath: tmpRoot,
      sessionId: 'sess-b16'
    });
    assert.ok(savedFindingId);
    const findings = sharedCtx.readSharedContext({ taskId: 'task-b16', excludeAgent: 'anbu', projectPath: tmpRoot, sessionId: 'sess-b16' });
    assert.strictEqual(findings.length, 1);
    assert.ok(sharedCtx.formatSharedContextBlock(findings).includes('@genin'));

    const projectStore = require('../dist/src/mcp/memory_project_store');
    assert.strictEqual(JSON.parse(projectStore.saveProjectContext(tmpRoot, 'Konoha B16 context', null, 'sess-b16')).status, 'saved');
    assert.strictEqual(JSON.parse(projectStore.getProjectContext(tmpRoot, 'sess-b16')).status, 'ok');
    assert.strictEqual(JSON.parse(projectStore.queryProjectMemory('Konoha', tmpRoot, null, null, 5, 'sess-b16')).status, 'ok');

    const personaDispatch = require('../dist/src/mcp/persona_memory_dispatch');
    const bound = (m) => (Array.isArray(m) ? m : []);
    const pmSaved = JSON.parse(personaDispatch.dispatchPersonaMemory('save_persona_memory', {
      agent_name: 'anbu', content: 'Always run build before shims', project_path: tmpRoot, session_id: 'sess-b16'
    }, 'anbu', bound));
    assert.strictEqual(pmSaved.status, 'saved');
    const pmList = JSON.parse(personaDispatch.dispatchPersonaMemory('list_persona_memories', {
      agent_name: 'anbu', project_path: tmpRoot, session_id: 'sess-b16'
    }, 'anbu', bound));
    assert.ok(pmList.count >= 1);
    assert.strictEqual(personaDispatch.dispatchPersonaMemory('unknown_tool', {}, 'anbu', bound), null);

    // Todo walkthrough sync
    const todoSync = require('../dist/src/mcp/todo_walkthrough_sync');
    const taskDir = path.join(tmpRoot, 'tasks', 'b16');
    const normalized = todoSync.normalizeTodoItems([{ id: 't1', task: 'Run build', status: 'spawn_pending' }]);
    assert.strictEqual(normalized[0].status, 'spawn_pending');
    const synced = todoSync.syncTodoAndWalkthrough({ phase: 'execute', plan_approved: true, tasks: normalized }, { client: 'codex', taskDir, syncDb: false });
    assert.ok(fs.existsSync(path.join(taskDir, 'TODO.md')));
    assert.strictEqual(synced.client_todo_directive.native_tool, 'update_plan');

    // Chunin knowledge
    const chuninKnowledge = require('../dist/src/workflow/chunin-intel/chunin_knowledge');
    assert.strictEqual(chuninKnowledge.saveChuninKnowledge({ content: '   ', dbPath: testDbPath }), null);
    const ckId = chuninKnowledge.saveChuninKnowledge({
      title: 'TS Node16 Exports',
      content: 'Use export { ... } for multi-export modules under Node16.',
      sourceUrls: ['https://www.typescriptlang.org/docs/'],
      projectPath: tmpRoot,
      sessionId: 'sess-b16',
      dbPath: testDbPath
    });
    assert.ok(ckId);
    assert.ok(chuninKnowledge.findSimilarChuninKnowledge({ query: 'Node16', projectPath: tmpRoot, sessionId: 'sess-b16', dbPath: testDbPath }).length >= 1);

    // QA retention
    const qaRetention = require('../dist/src/workflow/qa-automation/qa_retention');
    const qaBase = path.join(tmpRoot, '.konoha', 'tmp', 'qa');
    const oldRunDir = path.join(qaBase, 'qa-100-abcdef');
    const curRunDir = path.join(qaBase, 'qa-200-123456');
    fs.mkdirSync(oldRunDir, { recursive: true });
    fs.mkdirSync(curRunDir, { recursive: true });
    fs.utimesSync(oldRunDir, new Date(1000), new Date(1000));
    const ret = qaRetention.runQaRetention('qa-200-123456', {
      baseDir: qaBase,
      maxCount: 1,
      lookupAvailable: true,
      protectedRunIds: []
    });
    assert.strictEqual(ret.kept, 1);
    assert.strictEqual(ret.pruned, 1);

    console.log('✓ All test_core_ts_batch16 checks passed cleanly!');
  } finally {
    runtimeState.setWorkspaceRoot(origWorkspace);
    db.DB_PATH = origDbPath;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevDbPath === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbPath;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runBatch16Tests().catch((err) => {
  console.error(err);
  process.exit(1);
});
