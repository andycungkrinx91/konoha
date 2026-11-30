#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

async function main() {
  console.log('Running test_core_ts_batch14.js...');

  const modules = [
    'persona_memory_soul',
    'mcp/client_detection',
    'memory_brain',
    'memory_brain_export',
    'memory_provider_adapter',
    'persona_memory',
    'antigravity_agents',
    'bridge/request_budget',
    'code_intel/indexer',
    'mcp/skills_search_project'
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

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-b14-'));
  const prevHome = process.env.HOME;
  const prevDbPath = process.env.KONOHA_DB_PATH;
  const prevSemantic = process.env.KONOHA_SEMANTIC_SEARCH;
  const prevClient = process.env.ACTIVE_CLIENT;

  const db = require('../dist/src/db');
  const personaMemory = require('../dist/src/persona_memory');
  const origDbPath = db.DB_PATH;

  try {
    const testDbDir = path.join(tmpRoot, '.konoha');
    fs.mkdirSync(testDbDir, { recursive: true });
    const testDbPath = path.join(testDbDir, 'konoha.db');
    process.env.HOME = tmpRoot;
    process.env.KONOHA_DB_PATH = testDbPath;
    process.env.KONOHA_SEMANTIC_SEARCH = '0';
    personaMemory.DB_PATH = testDbPath;
    assert.strictEqual(db.DB_PATH, testDbPath, 'personaMemory.DB_PATH setter must update db.DB_PATH');

    // Soul resolution and prompt formatting
    const soulMod = require('../dist/src/persona_memory_soul');
    const soul = soulMod.getSoul({ agentName: 'anbu' });
    assert.ok(soul.archetype && soul.archetype.name.includes('Anbu'));
    assert.ok(soulMod.formatSoulBehavior(soul.archetype).includes('ASD-STE100'));
    assert.ok(soulMod.formatMemoriesForPrompt([{ memory_type: 'rule', content: 'Always test.' }]).includes('Always test.'));

    // Memory Brain, export/import, benchmark, and provider adapter
    const brain = require('../dist/src/memory_brain');
    const exporter = require('../dist/src/memory_brain_export');
    const adapter = require('../dist/src/memory_provider_adapter');
    const projDir = path.join(tmpRoot, 'proj');
    fs.mkdirSync(projDir, { recursive: true });

    assert.throws(
      () => brain.remember({ agentName: 'anbu', content: '', dbPath: testDbPath }),
      /cannot be empty/i
    );
    const saved = personaMemory.remember({
      agentName: 'anbu',
      title: 'Batch 14 Rule',
      content: 'Always verify compiled shims before testing.',
      projectPath: projDir,
      sourceType: 'code',
      sourceRef: 'src/persona_memory.ts:1',
      dbPath: testDbPath
    });
    assert.strictEqual(saved.created, true);

    const recalled = await personaMemory.recallAsync({
      agentName: 'anbu',
      query: 'compiled shims',
      projectPath: projDir,
      dbPath: testDbPath
    });
    assert.strictEqual(recalled.total, 1);
    assert.strictEqual(recalled.semantic_status, 'disabled');

    const bundle = exporter.exportMemoryBrain({ format: 'json', projectPath: projDir, dbPath: testDbPath });
    assert.strictEqual(bundle.memories.length, 1);
    const importTargetDb = path.join(tmpRoot, 'import.db');
    const imported = exporter.importMemoryBrain(bundle, { mode: 'merge', dbPath: importTargetDb });
    assert.strictEqual(imported.imported_memories, 1);
    const bench = exporter.benchmarkRetrieval([{ query: 'compiled shims', expectedId: saved.id }], { dbPath: testDbPath });
    assert.strictEqual(bench.recall_at_k, 1);

    const provider = adapter.getMemoryProvider({ enableGbrain: false });
    assert.strictEqual(provider.primary.authoritative, true);
    assert.strictEqual(provider.status().optional_external.enabled, false);

    // Client detection helpers
    const clientDet = require('../dist/src/mcp/client_detection');
    process.env.ACTIVE_CLIENT = 'codex';
    assert.strictEqual(clientDet.detectActiveClient(), 'codex');
    assert.strictEqual(clientDet.resolveDetectedSpawnClient('unattributed', 'universal'), 'universal');
    assert.strictEqual(clientDet.resolveFirstSpawnClient(['  ', 'claude'], 'universal'), 'claude');
    assert.ok(clientDet.getSessionKey(projDir, 'sess-14').includes(':sess-14'));

    // Antigravity agent builder & deployment
    const agyAgents = require('../dist/src/antigravity_agents');
    assert.strictEqual(agyAgents.validateAgentName('../evil'), false);
    const sanninJson = agyAgents.buildAgentJson({ name: 'sannin', description: 'Router', instructions: 'Route.', skills: ['konoha'] });
    assert.strictEqual(sanninJson.config.customAgent.enable_subagent_tools, true);
    const geninArgs = agyAgents.buildDefineSubagentArgs({ name: 'genin', description: 'Scout', instructions: 'Read only.' });
    assert.strictEqual(geninArgs.EnableWriteTools, false);
    const deployRes = agyAgents.deployAgentsToDir([{ name: 'anbu', description: 'Backend', instructions: 'Build.' }], path.join(tmpRoot, 'agy-agents'));
    assert.strictEqual(deployRes.deployed, 1);

    // Bridge request budget validation & compaction
    const budget = require('../dist/src/bridge/request_budget');
    assert.strictEqual(budget.validateRequestBudget(null).reason, 'invalid_payload');
    const huge = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content: 'x'.repeat(30000) }));
    const compactRes = budget.validateRequestBudget({ model: 'gemini-2.5-pro', messages: huge }, { COMPACT_THRESHOLD_TOKENS: 1000 });
    assert.strictEqual(compactRes.ok, true);
    assert.strictEqual(compactRes.compacted, true);
    const sb = budget.createSessionBudget(100);
    assert.strictEqual(sb.record(120).exhausted, true);

    // Code intelligence indexer sync & async + failure path
    const indexer = require('../dist/src/code_intel/indexer');
    assert.throws(() => indexer.indexRepository({ rootPath: path.join(tmpRoot, 'missing-dir') }), /not a directory/);
    fs.writeFileSync(path.join(projDir, 'app.js'), 'function greet(name) { return "hi " + name; }\nmodule.exports = { greet };\n');
    const syncIdx = indexer.indexRepository({ rootPath: projDir });
    assert.strictEqual(syncIdx.status, 'fresh');
    assert.ok(syncIdx.indexed >= 1);
    const asyncIdx = await indexer.indexRepositoryAsync({ rootPath: projDir, embed: false, force: true });
    assert.strictEqual(asyncIdx.status, 'fresh');
    assert.ok(asyncIdx.symbols >= 1);
    const codeIntelStore = require('../dist/src/code_intel/store');
    codeIntelStore.closeConnection();
    codeIntelStore.closeConnection();

    // Project skill detection & keyword search
    const ssp = require('../dist/src/mcp/skills_search_project');
    const projSkillsRoot = path.join(projDir, '.agents', 'skills');
    fs.mkdirSync(path.join(projSkillsRoot, 'demo-proj-skill'), { recursive: true });
    fs.writeFileSync(path.join(projSkillsRoot, 'demo-proj-skill', 'SKILL.md'), '---\nname: demo-proj-skill\ndescription: Demo\n---\n# Demo\n');
    assert.deepStrictEqual(ssp.autoDetectSkills(projSkillsRoot), ['demo-proj-skill']);
    const mig = require('../dist/src/migrate');
    const migConn = mig.setupDb(testDbPath);
    try {
      mig.migrateSkill(migConn, 'demo-proj-skill', true, projSkillsRoot);
      const hits = ssp.querySkillsByKeyword(migConn, 'demo-proj-skill', 5);
      assert.ok(hits.some((r) => r.name === 'demo-proj-skill'));
    } finally {
      migConn.close();
    }

    console.log('✓ All test_core_ts_batch14 checks passed cleanly!');
  } finally {
    try {
      require('../dist/src/code_intel/store').closeConnection();
    } catch (_) {
      /* store may not have been loaded */
    }
    db.DB_PATH = origDbPath;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevDbPath === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbPath;
    if (prevSemantic === undefined) delete process.env.KONOHA_SEMANTIC_SEARCH;
    else process.env.KONOHA_SEMANTIC_SEARCH = prevSemantic;
    if (prevClient === undefined) delete process.env.ACTIVE_CLIENT;
    else process.env.ACTIVE_CLIENT = prevClient;
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
});
