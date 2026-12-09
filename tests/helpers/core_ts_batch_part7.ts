'use strict';

/**
 * Core TS batch behavioral checks — Part 7 (Batches 12, 13, and 14).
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

/** Run Core TS Batch 12 checks: agent_contract, webhooks, telegram config, db_bridges, persona projects, langgraph budget, cyber pack, db recovery/savings, compaction. */
async function runBatch12() {
  await withBatchIsolation('konoha-b12-', async (tmpRoot) => {
    for (const modRel of ['mcp/langgraph/budget', 'telegram/config', 'agent_contract']) {
      assertPureTsCompiled(modRel);
    }

    const db = require(path.join(REPO_ROOT, 'dist/src/db'));
    const testDbDir = path.join(tmpRoot, '.konoha');
    fs.mkdirSync(testDbDir, { recursive: true });
    const testDbPath = path.join(testDbDir, 'skills.db');
    setProcessHome(tmpRoot);
    db.DB_PATH = testDbPath;
    const initConn = db.getConnection(testDbPath, false);
    db.ensureSchema(initConn);
    initConn.close();

    const contract = require(path.join(REPO_ROOT, 'dist/src/agent_contract'));
    const light = contract.buildMainAgentContract('codex');
    assert.ok(light.includes(contract.CONTRACT_VERSION));
    assert.ok(Buffer.byteLength(light, 'utf8') <= 1800);
    assert.strictEqual(contract.validateContractText(light).ok, true);
    assert.ok(contract.buildSubagentContract('claude').includes('Destructive command'));
    const managed = contract.buildManagedContract(`keep\n\n${light}\n`, light);
    assert.ok(managed.startsWith('keep\n\n'));
    assert.strictEqual(managed.split(contract.CONTRACT_START).length, 2);

    const webhooks = require('@konoha/kernel').webhookManager;
    assert.throws(() => webhooks.createWebhook({ name: '', url: 'https://example.com' }), /required/i);
    assert.throws(() => webhooks.createWebhook({ name: 'bad', url: 'ftp://example.com' }), /Invalid URL/i);
    process.env.KONOHA_ALLOW_PRIVATE_BRIDGE_TARGETS = '1';
    const createdWh = webhooks.createWebhook({
      name: 'batch12-hook', url: 'https://127.0.0.1:9999/hook', auth_type: 'bearer', auth_token: 'secret-token-123'
    });
    assert.strictEqual(createdWh.auth_token, 'secret-token-123');
    assert.strictEqual(webhooks.listWebhooks().length, 1);
    const updatedWh = webhooks.updateWebhook(createdWh.id, { auth_token: '******', enabled: false });
    assert.strictEqual(updatedWh.auth_token, 'secret-token-123');
    assert.strictEqual(updatedWh.enabled, false);
    assert.strictEqual(webhooks.deleteWebhook(createdWh.id), true);

    const tgConfig = require(path.join(REPO_ROOT, 'dist/src/telegram/config'));
    const savedTg = tgConfig.saveTelegramConfig({
      enabled: true, mode: 'two_way', bot_token: '12345:abcdef', chat_id: -100999, webhook_secret: 'wh-sec'
    });
    assert.strictEqual(savedTg.enabled, 1);
    assert.strictEqual(savedTg.mode, 'two_way');
    assert.strictEqual(savedTg.chat_id, '-100999');
    assert.strictEqual(savedTg.bot_token, '12345:abcdef');
    const preservedTg = tgConfig.saveTelegramConfig({ bot_token: '12345...def', webhook_secret: '***' });
    assert.strictEqual(preservedTg.bot_token, '12345:abcdef');
    assert.strictEqual(preservedTg.webhook_secret, 'wh-sec');
    assert.strictEqual(tgConfig.setTelegramEnabled(false).enabled, 0);

    const dbBridges = require('@konoha/kernel').dbBridges;
    dbBridges.upsertBridge({ name: 'local-openai', port: 11435, provider: 'openai', apiKey: 'sk-test-key' }, testDbPath);
    const bridges = dbBridges.listBridges(testDbPath);
    assert.strictEqual(bridges.length, 1);
    assert.strictEqual(bridges[0].apiKey, 'sk-test-key');
    dbBridges.setStreamUsage('local-openai', true, testDbPath);
    assert.strictEqual(dbBridges.listBridges(testDbPath)[0].supportsStreamUsage, true);
    dbBridges.setEnabled('local-openai', false, testDbPath);
    assert.strictEqual(dbBridges.listBridges(testDbPath)[0].enabled, false);
    dbBridges.deleteBridge('local-openai', testDbPath);
    assert.strictEqual(dbBridges.listBridges(testDbPath).length, 0);
    const bridgeCli = spawnSync(process.execPath, [path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'db_bridges.js'), '--list'], {
      cwd: REPO_ROOT,
      env: makeHomeEnv(tmpRoot, { KONOHA_DB_PATH: testDbPath }),
      encoding: 'utf8'
    });
    assert.strictEqual(bridgeCli.status, 0, bridgeCli.stderr);
    assert.deepStrictEqual(JSON.parse(bridgeCli.stdout), []);

    const pmp = require('@konoha/domain').personaMemoryProjects;
    const projDir = path.join(tmpRoot, 'sample-nextjs');
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, 'package.json'), JSON.stringify({
      name: 'sample-nextjs',
      dependencies: { next: '15.0.0', tailwindcss: '^4.0.0' }
    }));
    const hash = pmp.saveOrUpdateProject(projDir, 'summary text', null, testDbPath);
    assert.strictEqual(hash.length, 12);
    const profile = pmp.getProjectProfile(hash, testDbPath);
    assert.ok(profile && profile.framework.includes('Next.js'));
    assert.strictEqual(pmp.listProjects(testDbPath).length, 1);
    assert.strictEqual(pmp.deleteProject(hash, true, testDbPath), true);

    const budget = require(path.join(REPO_ROOT, 'dist/src/mcp/langgraph/budget'));
    const res1 = budget.finalizeNodeResult({ turnTokensUsed: 0, tokenBudget: 8192 }, { answer: 'ok' }, 'kage');
    assert.strictEqual(res1.budgetExceeded, false);
    assert.strictEqual(res1.resumeNode, 'kage');
    const res2 = budget.finalizeNodeResult(
      { turnTokensUsed: 8190, tokenBudget: 8192 },
      { text: 'long enough to pass cap' },
      'kage',
      { selfResume: true, selfNode: 'anbu' }
    );
    assert.strictEqual(res2.budgetExceeded, true);
    assert.strictEqual(res2.resumeNode, 'anbu');

    const cyberPack = require('@konoha/domain').cyberPack;
    const longName = `skills/${'a'.repeat(110)}/SKILL.md`;
    const tarBuf = cyberPack.createTar([{ name: longName, data: Buffer.from('hello') }]);
    const parsedTar = cyberPack.readTar(tarBuf);
    assert.strictEqual(parsedTar.length, 1);
    assert.strictEqual(parsedTar[0].name, longName);
    assert.strictEqual(parsedTar[0].data.toString('utf8'), 'hello');
    assert.strictEqual(cyberPack.getState(), 'absent');
    await assert.rejects(() => cyberPack.install({ confirm: false }), /CYBER_PACK_CONFIRM_REQUIRED|--confirm/);

    const recovery = require('@konoha/kernel').dbRecovery;
    assert.strictEqual(recovery.validateDatabasePath('').code, 'INVALID_PATH');
    assert.strictEqual(recovery.validateDatabasePath(`${testDbDir}/../escape.db`).code, 'PATH_TRAVERSAL_REJECTED');
    assert.strictEqual(recovery.checkIntegrity(testDbPath).ok, true);
    assert.strictEqual(recovery.checkDatabase(testDbPath).ok, true);

    const savings = require('@konoha/kernel').dbSavings;
    assert.strictEqual(savings.computeNetSavings(10, 25), -15);
    assert.strictEqual(savings.getSavingsReport(testDbPath).alltime.no_data, true);
    const savingsCli = spawnSync(process.execPath, [path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'db_savings.js'), testDbPath], {
      cwd: REPO_ROOT,
      env: makeHomeEnv(tmpRoot, { KONOHA_DB_PATH: testDbPath }),
      encoding: 'utf8'
    });
    assert.strictEqual(savingsCli.status, 0, savingsCli.stderr);
    assert.strictEqual(JSON.parse(savingsCli.stdout).alltime.no_data, true);

    const compaction = require('@konoha/kernel').contextCompaction;
    assert.strictEqual(compaction.resolveDynamicInputQuota({ explicitQuota: 4000 }), 4000);
    assert.strictEqual(compaction.resolveCompactionThreadRef({ taskId: 'b12-task', agent: 'anbu' }).checkpoint_ns, 'agent:anbu');
    const captured = compaction.captureLangGraphCompactionState({ taskId: 'b12-task', agent: 'anbu', work: 'migrate batch 12', dbPath: testDbPath });
    assert.strictEqual(captured.ok, true);
    const latest = compaction.getLatestLangGraphCompactionState({ taskId: 'b12-task', agent: 'anbu', dbPath: testDbPath });
    assert.ok(latest && latest.state && latest.state.agent === 'anbu');
    compaction.resetAgentInputTokens();
  });
}

/** Run Core TS Batch 13 checks: code_intel provenance/store/graph_resolver, memory brain graph/maintenance, migrate + CLI entrypoint. */
async function runBatch13() {
  await withBatchIsolation('konoha-b13-', async (tmpRoot) => {
    for (const modRel of ['code_intel/graph_resolver', 'code_intel/provenance', 'code_intel/store', 'migrate']) {
      assertPureTsCompiled(modRel);
    }

    const db = require(path.join(REPO_ROOT, 'dist/src/db'));
    const testDbDir = path.join(tmpRoot, '.konoha');
    fs.mkdirSync(testDbDir, { recursive: true });
    const testDbPath = path.join(testDbDir, 'konoha.db');
    setProcessHome(tmpRoot);
    process.env.KONOHA_DB_PATH = testDbPath;
    process.env.KONOHA_SEMANTIC_SEARCH = '0';
    db.DB_PATH = testDbPath;

    const provenance = require(path.join(REPO_ROOT, 'dist/src/code_intel/provenance'));
    assert.strictEqual(provenance.classifyEngineProvenance('tree-sitter-wasm').provenance, 'parser');
    assert.strictEqual(provenance.classifyEngineProvenance('lexer').verified, false);
    assert.strictEqual(provenance.resolveRefProvenance('lexer', null).resolved, false);
    assert.strictEqual(provenance.classifySemanticStatus({ enabled: false, semanticFailed: true, failureReason: 'offline' }).semanticStatus, 'disabled');

    const store = require(path.join(REPO_ROOT, 'dist/src/code_intel/store'));
    const graphResolver = require(path.join(REPO_ROOT, 'dist/src/code_intel/graph_resolver'));
    const codeRepo = path.join(tmpRoot, 'sample-repo');
    fs.mkdirSync(path.join(codeRepo, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(codeRepo, 'lib', 'util.js'), 'exports.helper = () => 1;\n');
    fs.writeFileSync(path.join(codeRepo, 'index.js'), 'const { helper } = require("./lib/util");\n');

    db.DB_PATH = path.join(tmpRoot, 'code_intel.db');
    const ciConn = store.openConnection();
    try {
      const rootHash = store.ensureRoot(ciConn, codeRepo);
      const utilId = store.writeFile(
        ciConn, rootHash,
        { relPath: 'lib/util.js', language: 'javascript', byteSize: 28, lineCount: 1, contentHash: store.contentHash('exports.helper = () => 1;\n') },
        { parseEngine: 'tree-sitter-wasm', symbols: [{ name: 'helper', kind: 'function', startLine: 1, endLine: 1, language: 'javascript' }], refs: [], imports: [] },
        [{ startLine: 1, endLine: 1, body: 'exports.helper = () => 1;', symbolName: 'helper' }]
      );
      const idxId = store.writeFile(
        ciConn, rootHash,
        { relPath: 'index.js', language: 'javascript', byteSize: 42, lineCount: 1, contentHash: store.contentHash('require("./lib/util")') },
        { parseEngine: 'tree-sitter-wasm', symbols: [], refs: [{ targetName: 'helper', kind: 'call', line: 1 }], imports: [{ specifier: './lib/util', edgeKind: 'imports' }] },
        [{ startLine: 1, endLine: 1, body: 'const { helper } = require("./lib/util");' }]
      );
      assert.ok(utilId > 0 && idxId > 0);
      assert.strictEqual(graphResolver.resolveEdgesForRoot(ciConn, rootHash, codeRepo), 1, 'relative require edge should resolve to lib/util.js');
      const neighbors = store.getFileGraphNeighbors(ciConn, utilId);
      assert.ok(neighbors.incoming.some((d: { rel_path: string }) => d.rel_path === 'index.js'));
      assert.ok(neighbors.inboundRefs.some((d: { rel_path: string }) => d.rel_path === 'index.js'));
      assert.strictEqual(graphResolver.resolveEdgesForRoot(ciConn, 'missing-root', codeRepo), 0);
      assert.throws(() => store.writeChunkEmbeddingsById(ciConn, rootHash, ' ', [{ chunkId: 1, vector: [1, 0] }]), /embedding_model is required/);
    } finally {
      store.closeConnection(ciConn);
    }

    const memDbPath = path.join(tmpRoot, 'memory.db');
    const domain = require('@konoha/domain');
    const lifecycle = domain.memoryBrainLifecycle;
    const graph = domain.memoryBrainGraph;
    const maintenance = domain.memoryBrainMaintenance;

    const mem1 = domain.saveMemory('anbu', 'Always validate API input schemas.', 'Input Guard', 'rule', 'security', 2, codeRepo, null, 'sess-1', memDbPath);
    const mem2 = domain.saveMemory({
      agentName: 'anbu', content: 'always validate api input schemas.', title: 'Input Guard Dup',
      projectPath: codeRepo, sessionId: 'sess-1', verified: false, dbPath: memDbPath
    });
    assert.ok(mem1 && mem2 && mem1 !== mem2);
    assert.strictEqual(domain.memoryContentExists('Always validate API input schemas.', 'anbu', null, null, memDbPath), true);
    assert.strictEqual(domain.memoryContentExists('   ', 'anbu', null, null, memDbPath), false);

    assert.throws(() => lifecycle.correctMemory({ id: 'nonexistent-id', newContent: 'Updated', dbPath: memDbPath }), /not found/i);
    assert.strictEqual(lifecycle.verifyMemory({ id: mem1, actor: 'kage', evidenceRef: 'audit#1', dbPath: memDbPath }).verification_status, 'confirmed');
    const link = graph.linkMemories({ sourceId: mem1, targetId: mem2, relationType: 'supports', evidenceRef: 'review#1', dbPath: memDbPath });
    assert.strictEqual(link.relation_type, 'supports');
    const trav = graph.traverseKnowledgeGraph({ memoryId: mem1, depth: 1, projectPath: codeRepo, dbPath: memDbPath });
    assert.ok(trav.nodes.length >= 2 && trav.edges.length >= 1);

    const dryMaint = maintenance.runMemoryMaintenance({ projectPath: codeRepo, dryRun: true, dbPath: memDbPath });
    assert.ok(dryMaint.proposed.some((p: { action: string; memory_id: string }) => p.action === 'deduplicate' && p.memory_id === mem2));
    const appliedMaint = maintenance.runMemoryMaintenance({ projectPath: codeRepo, dryRun: false, dbPath: memDbPath });
    assert.ok(appliedMaint.applied >= 1);
    assert.strictEqual(maintenance.revertMaintenanceRun({ runId: appliedMaint.run_id, dbPath: memDbPath }).ok, true);

    const migrateRefs = domain.migrateReferences;
    const migrate = require(path.join(REPO_ROOT, 'dist/src/migrate'));
    const skillsDir = path.join(tmpRoot, 'skills');
    const skillFolder = path.join(skillsDir, 'genin-skill');
    fs.mkdirSync(path.join(skillFolder, 'references'), { recursive: true });
    fs.writeFileSync(path.join(skillFolder, 'SKILL.md'), '---\nname: genin-skill\ndescription: Code exploration skill\n---\n# Genin Skill\nExplore cleanly.\n');
    fs.writeFileSync(path.join(skillFolder, 'references', 'guide.md'), '# Reference Guide\nUse bounded reads.\n');

    const migDbPath = path.join(tmpRoot, 'mig.db');
    const migRes = await migrate.runMigration({ skillsDir, dbPath: migDbPath, clean: true, skipEmbeddings: true, requireSkill: ['genin-skill'] });
    assert.strictEqual(migRes.ok, true);
    assert.ok(migRes.indexed >= 2, 'must index SKILL.md and reference');
    assert.strictEqual((await migrate.runMigration({ skillsDir, dbPath: migDbPath, skipEmbeddings: true, requireSkill: ['nonexistent-skill'] })).ok, false);

    const conn = migrate.setupDb(migDbPath);
    try {
      assert.strictEqual(migrateRefs._migrateReferences(conn, skillFolder, 'genin-skill', false, () => {}), 1);
    } finally {
      conn.close();
    }

    const cliHelp = spawnSync(process.execPath, [path.join(REPO_ROOT, 'dist', 'src', 'migrate.js'), '--help'], {
      cwd: REPO_ROOT,
      env: makeHomeEnv(tmpRoot, { KONOHA_DB_PATH: migDbPath }),
      encoding: 'utf8'
    });
    assert.strictEqual(cliHelp.status, 0, cliHelp.stderr);
    assert.ok(cliHelp.stdout.includes('Usage: migrate.js'));

    const cmdMigrate = require(path.join(REPO_ROOT, 'dist/bin/commands/migrate'));
    assert.strictEqual(typeof cmdMigrate.cmdMigrate, 'function');
  });
}

/** Run Core TS Batch 14 checks: client_detection, antigravity_agents, request_budget, indexer, skills_search_project, personaMemory. */
async function runBatch14() {
  await withBatchIsolation('konoha-b14-', async (tmpRoot) => {
    for (const modRel of ['mcp/client_detection', 'antigravity_agents', 'bridge/request_budget', 'code_intel/indexer', 'mcp/skills_search_project']) {
      assertPureTsCompiled(modRel);
    }

    const db = require(path.join(REPO_ROOT, 'dist/src/db'));
    const domain = require('@konoha/domain');
    const personaMemory = domain.personaMemory;

    const testDbPath = path.join(tmpRoot, '.konoha', 'konoha.db');
    fs.mkdirSync(path.dirname(testDbPath), { recursive: true });
    setProcessHome(tmpRoot);
    process.env.KONOHA_DB_PATH = testDbPath;
    process.env.KONOHA_SEMANTIC_SEARCH = '0';
    personaMemory.DB_PATH = testDbPath;
    assert.strictEqual(db.DB_PATH, testDbPath, 'personaMemory.DB_PATH setter must update db.DB_PATH');

    const soul = domain.getSoul({ agentName: 'anbu' });
    assert.ok(soul.archetype && soul.archetype.name.includes('Anbu'));
    assert.ok(domain.formatSoulBehavior(soul.archetype).includes('ASD-STE100'));
    assert.ok(domain.formatMemoriesForPrompt([{ memory_type: 'rule', content: 'Always test.' }]).includes('Always test.'));

    const projDir = path.join(tmpRoot, 'proj');
    fs.mkdirSync(projDir, { recursive: true });
    assert.throws(() => domain.remember({ agentName: 'anbu', content: '', dbPath: testDbPath }), /cannot be empty/i);
    const saved = personaMemory.remember({
      agentName: 'anbu', title: 'Batch 14 Rule', content: 'Always verify compiled shims before testing.',
      projectPath: projDir, sourceType: 'code', sourceRef: 'src/persona_memory.ts:1', dbPath: testDbPath
    });
    assert.strictEqual(saved.created, true);

    const recalled = await personaMemory.recallAsync({ agentName: 'anbu', query: 'compiled shims', projectPath: projDir, dbPath: testDbPath });
    assert.strictEqual(recalled.total, 1);
    assert.strictEqual(recalled.semantic_status, 'disabled');

    const bundle = domain.exportMemoryBrain({ format: 'json', projectPath: projDir, dbPath: testDbPath });
    assert.strictEqual(bundle.memories.length, 1);
    const imported = domain.importMemoryBrain(bundle, { mode: 'merge', dbPath: path.join(tmpRoot, 'import.db') });
    assert.strictEqual(imported.imported_memories, 1);
    assert.strictEqual(domain.benchmarkRetrieval([{ query: 'compiled shims', expectedId: saved.id }], { dbPath: testDbPath }).recall_at_k, 1);

    const provider = domain.getMemoryProvider({ enableGbrain: false });
    assert.strictEqual(provider.primary.authoritative, true);
    assert.strictEqual(provider.status().optional_external.enabled, false);

    const clientDet = require(path.join(REPO_ROOT, 'dist/src/mcp/client_detection'));
    process.env.ACTIVE_CLIENT = 'codex';
    assert.strictEqual(clientDet.detectActiveClient(), 'codex');
    assert.strictEqual(clientDet.resolveDetectedSpawnClient('unattributed', 'universal'), 'universal');
    assert.strictEqual(clientDet.resolveFirstSpawnClient(['  ', 'claude'], 'universal'), 'claude');
    assert.ok(clientDet.getSessionKey(projDir, 'sess-14').includes(':sess-14'));

    const agyAgents = require(path.join(REPO_ROOT, 'dist/src/antigravity_agents'));
    assert.strictEqual(agyAgents.validateAgentName('../evil'), false);
    assert.strictEqual(agyAgents.buildAgentJson({ name: 'sannin', description: 'Router', instructions: 'Route.', skills: ['konoha'] }).config.customAgent.enable_subagent_tools, true);
    assert.strictEqual(agyAgents.buildDefineSubagentArgs({ name: 'genin', description: 'Scout', instructions: 'Read only.' }).EnableWriteTools, false);
    assert.strictEqual(agyAgents.deployAgentsToDir([{ name: 'anbu', description: 'Backend', instructions: 'Build.' }], path.join(tmpRoot, 'agy-agents')).deployed, 1);

    const budget = require(path.join(REPO_ROOT, 'dist/src/bridge/request_budget'));
    assert.strictEqual(budget.validateRequestBudget(null).reason, 'invalid_payload');
    const huge = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', content: 'x'.repeat(30000) }));
    const compactRes = budget.validateRequestBudget({ model: 'gemini-2.5-pro', messages: huge }, { COMPACT_THRESHOLD_TOKENS: 1000 });
    assert.strictEqual(compactRes.ok, true);
    assert.strictEqual(compactRes.compacted, true);
    assert.strictEqual(budget.createSessionBudget(100).record(120).exhausted, true);

    const indexer = require(path.join(REPO_ROOT, 'dist/src/code_intel/indexer'));
    assert.throws(() => indexer.indexRepository({ rootPath: path.join(tmpRoot, 'missing-dir') }), /not a directory/);
    fs.writeFileSync(path.join(projDir, 'app.js'), 'function greet(name) { return "hi " + name; }\nmodule.exports = { greet };\n');
    const syncIdx = indexer.indexRepository({ rootPath: projDir });
    assert.strictEqual(syncIdx.status, 'fresh');
    assert.ok(syncIdx.indexed >= 1);
    const asyncIdx = await indexer.indexRepositoryAsync({ rootPath: projDir, embed: false, force: true });
    assert.strictEqual(asyncIdx.status, 'fresh');
    assert.ok(asyncIdx.symbols >= 1);
    const codeIntelStore = require(path.join(REPO_ROOT, 'dist/src/code_intel/store'));
    codeIntelStore.closeConnection();
    codeIntelStore.closeConnection();

    const ssp = require(path.join(REPO_ROOT, 'dist/src/mcp/skills_search_project'));
    const projSkillsRoot = path.join(projDir, '.agents', 'skills');
    fs.mkdirSync(path.join(projSkillsRoot, 'demo-proj-skill'), { recursive: true });
    fs.writeFileSync(path.join(projSkillsRoot, 'demo-proj-skill', 'SKILL.md'), '---\nname: demo-proj-skill\ndescription: Demo\n---\n# Demo\n');
    assert.deepStrictEqual(ssp.autoDetectSkills(projSkillsRoot), ['demo-proj-skill']);
    const mig = require(path.join(REPO_ROOT, 'dist/src/migrate'));
    const migConn = mig.setupDb(testDbPath);
    try {
      mig.migrateSkill(migConn, 'demo-proj-skill', true, projSkillsRoot);
      assert.ok(ssp.querySkillsByKeyword(migConn, 'demo-proj-skill', 5).some((r: { name: string }) => r.name === 'demo-proj-skill'));
    } finally {
      migConn.close();
    }
  });
}

module.exports = { runBatch12, runBatch13, runBatch14 };
