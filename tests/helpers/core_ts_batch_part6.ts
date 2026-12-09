'use strict';

/**
 * Core TS batch behavioral checks — Part 6 (Batches 8 and 11).
 */

const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {
  REPO_ROOT,
  assertPureTsCompiled,
  withBatchIsolation,
  makeHomeEnv,
  setProcessHome,
  makeShapePng
} = require('./core_ts_batch_shared.ts');

/** Run Core TS Batch 8 checks: parser_wasm, walker, three_asset helpers, sidecar/raw, backup_mgr, worktree_isolation, deploy_installer. */
async function runBatch8() {
  await withBatchIsolation('konoha-core-ts-b8-', async (tmpRoot) => {
    const parserWasm = require(path.join(REPO_ROOT, 'dist/src/code_intel/parser_wasm'));
    const walker = require(path.join(REPO_ROOT, 'dist/src/code_intel/walker'));

    assert.ok(parserWasm.getParserVersion().startsWith('ts-wasm-v1-'));
    const javaUnsupported = await parserWasm.parseFileAsync('public class Foo {}', 'java', 'Foo.java');
    assert.strictEqual(javaUnsupported.parseEngine, 'unsupported');
    assert.deepStrictEqual(javaUnsupported.symbols, []);

    const md = await parserWasm.parseFileAsync('# Intro\n\n## Details\nBody\n', 'markdown', 'README.md');
    assert.strictEqual(md.parseEngine, 'structured-markdown');
    assert.ok(md.symbols.some((s: { name: string }) => s.name === 'Intro'));
    assert.strictEqual((await parserWasm.parseFileAsync('{"name":"konoha"}', 'json', 'package.json')).parseEngine, 'structured-config');

    const php = await parserWasm.parseFileAsync('<?php function greet() { return 1; }', 'php', 'index.php');
    assert.strictEqual(php.parseEngine, 'lexer');
    assert.ok(php.symbols.some((s: { name: string }) => s.name === 'greet'));

    const wasmRes = await parserWasm.parseFileAsync('function hello(x) { return x + 1; }', 'javascript', 'hello.js');
    assert.strictEqual(wasmRes.parseEngine, 'tree-sitter-wasm');
    assert.ok(wasmRes.symbols.some((s: { name: string }) => s.name === 'hello'));

    process.env.KONOHA_GRAMMARS_DIR = path.join(tmpRoot, 'missing-grammars');
    await assert.rejects(() => parserWasm.parseFileAsync('function fail() {}', 'javascript', 'fail.js'), /WASM_GRAMMAR_LOCK_MISSING/);
    delete process.env.KONOHA_GRAMMARS_DIR;

    const walkDir = path.join(tmpRoot, 'repo-walk');
    fs.mkdirSync(path.join(walkDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(walkDir, '.gitignore'), '*.log\n');
    fs.writeFileSync(path.join(walkDir, 'src', 'app.js'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(walkDir, 'trace.log'), 'ignored');
    fs.writeFileSync(path.join(walkDir, 'big.js'), 'x'.repeat(200));

    const syncWalk = walker.walk(walkDir, { maxFileBytes: 80 });
    const asyncWalk = await walker.walkAsync(walkDir, { maxFileBytes: 80 });
    assert.strictEqual(syncWalk.files.length, 1);
    assert.strictEqual(syncWalk.files[0].relPath, 'src/app.js');
    assert.deepStrictEqual(
      asyncWalk.files.map((f: { relPath: string }) => f.relPath),
      syncWalk.files.map((f: { relPath: string }) => f.relPath)
    );
    assert.ok(syncWalk.skipped.some((s: { reason: string; relPath: string }) => /^too large: /.test(s.reason) && s.relPath === 'big.js'));

    const silhouette = require(path.join(REPO_ROOT, 'dist/src/mcp/three_asset/silhouette'));
    const styleProfile = require(path.join(REPO_ROOT, 'dist/src/mcp/three_asset/style_profile'));
    const promptSynth = require(path.join(REPO_ROOT, 'dist/src/mcp/three_asset/prompt_synthesizer'));
    const specSchema = require(path.join(REPO_ROOT, 'dist/src/mcp/three_asset/spec_schema'));
    const dslParser = require(path.join(REPO_ROOT, 'dist/src/mcp/three_asset/dsl_parser'));
    const blenderInstaller = require(path.join(REPO_ROOT, 'dist/src/mcp/three_asset/blender_installer'));

    const pngA = path.join(tmpRoot, 'sq-a.png');
    const pngB = path.join(tmpRoot, 'sq-b.png');
    makeShapePng(pngA, false);
    makeShapePng(pngB, true);
    assert.strictEqual(silhouette.maskIoU(pngA, pngA), 1);
    const partialIou = silhouette.maskIoU(pngA, pngB);
    assert.ok(partialIou > 0.5 && partialIou < 1);
    assert.strictEqual(silhouette.boxRatioOk(pngA, 1.0, 0.1), true);
    assert.ok(silhouette.symmetryScore(pngA) >= 0.99);
    assert.strictEqual(silhouette.maskIoU(path.join(tmpRoot, 'missing.png'), pngA), null);
    assert.strictEqual(silhouette.symmetryScore(null), null);

    const styled = styleProfile.applyGenerationProfile({
      nodes: [{
        name: 'base',
        geometry: { type: 'box', params: { width: 10, height: 10, depth: 10 } },
        material: { color: '#ff0000', metalness: 0.5, roughness: 0.3 },
        transform: { position: [0, -5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }
      }]
    });
    assert.ok(styled.nodes.length >= 6);
    assert.strictEqual(styleProfile.scoreSpec(null).ok, false);
    assert.strictEqual(styleProfile.scoreSpec(null).score, 0);
    assert.ok(styleProfile.scoreSpec(styled).score >= 50);

    assert.strictEqual(typeof promptSynth.extractPalette('crimson and neon cyan cyberpunk'), 'object');
    const kbSpec = promptSynth.synthesizeSceneFromPrompt('mechanical keyboard with cyan LEDs', 'MechBoard', 8000);
    assert.ok(kbSpec && Array.isArray(kbSpec.nodes) && kbSpec.nodes.length > 0);
    assert.strictEqual(promptSynth.synthesizeSceneFromPrompt('ordinary plain paragraph'), null);

    assert.strictEqual(specSchema.inferArchetypeFromPrompt('crimson dragon'), 'game-creature');
    const defSpec = specSchema.createDefaultSceneSpec('commerce', 'ShopHero', 5000);
    assert.ok(defSpec && Array.isArray(defSpec.nodes) && defSpec.nodes.length > 0);
    const validated = specSchema.validateSceneSpec(defSpec);
    assert.strictEqual(validated.name, 'ShopHero');
    assert.strictEqual(validated.archetype, 'commerce');
    assert.throws(() => specSchema.validateSceneSpec(null), /must be a non-null object/);
    assert.throws(() => specSchema.validateSceneSpec({ nodes: [] }), /non-empty nodes array/);
    assert.notStrictEqual(specSchema.customizeSpecFromPrompt(defSpec, 'crimson hero'), defSpec);

    assert.strictEqual(dslParser.normalizePolycount('low'), 1500);
    assert.strictEqual(dslParser.extractDslPayload('{"nodes":[]}'), null);
    const dslInput = [
      'name TestWidget', 'archetype game-prop', 'polycount medium', 'subtract cutout {',
      '  box 2 2 2 as outer #3b82f6 metal 0.8 rough 0.2', '  --', '  cylinder 0.5 0.5 3 as hole #111827', '} end'
    ].join('\n');
    const parsedDsl = dslParser.parseKonohaDSL(dslInput);
    assert.strictEqual(parsedDsl.spec.name, 'TestWidget');
    assert.strictEqual(parsedDsl.spec.target_polycount, 8000);
    assert.ok(dslParser.specToDSL(parsedDsl.spec).includes('subtract cutout'));
    assert.throws(() => dslParser.parseKonohaDSL('name OnlyHeaderNoShapes'), /DslParseError/);

    assert.deepStrictEqual(blenderInstaller.parseBlenderVersionBanner('Blender 4.2.3 LTS'), { semver: '4.2.3', version: '4.2.3 LTS' });
    assert.strictEqual(blenderInstaller.parseBlenderVersionBanner('not blender'), null);
    process.env.KONOHA_BLENDER_DISABLED = '1';
    assert.deepStrictEqual(blenderInstaller.findInstalledBlenderBinaries(), []);
    assert.strictEqual(blenderInstaller.getBlenderStatus({ forceRefresh: true }).installed, false);
    delete process.env.KONOHA_BLENDER_DISABLED;

    const raw = require(path.join(REPO_ROOT, 'dist/src/bridge/sidecar/raw'));
    const prompt = raw.formatMessagesAsPrompt(
      [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Run tool.' }, { role: 'tool', name: 'echo', content: 'ok' }],
      [{ type: 'function', function: { name: 'echo', parameters: { type: 'object' } } }]
    );
    assert.ok(prompt.includes('[System]\nBe brief.') && prompt.includes('## echo'));

    const parsedFence = raw.parseToolCalls(
      'Thinking\n<tool_call>{"name":"real_tool","arguments":{"k":1}}</tool_call>\n<observation>fake</observation>\n<tool_call>{"name":"hallucinated","arguments":{}}</tool_call>'
    );
    assert.strictEqual(parsedFence.toolCalls.length, 1);
    assert.strictEqual(parsedFence.toolCalls[0].function.name, 'real_tool');
    const parsedXml = raw.parseToolCalls('<invoke><tool_name>alpha</tool_name><parameter name="x">1</parameter></invoke><tool_use><name>beta</name><input><y>2</y></input></tool_use>');
    assert.strictEqual(parsedXml.toolCalls.length, 2);
    await assert.rejects(() => raw.callRawInference({ bridgeConfig: { provider: 'openai', targetUrl: '' } }, [{ role: 'user', content: 'hi' }], 'm'), /targetUrl is not configured/);

    let mode = 'ok';
    const srv = http.createServer((_req: unknown, res: { writeHead: (c: number, h: Record<string, string>) => void; end: (s: string) => void }) => {
      if (mode === 'err') {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'bad gateway' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'pong', tool_calls: null } }], usage: { prompt_tokens: 4, completion_tokens: 1 } }));
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    try {
      const port = srv.address().port;
      const okRes = await raw.callRawInference(
        { bridgeConfig: { provider: 'openai', targetUrl: `http://127.0.0.1:${port}` }, requestedModel: 'gpt-4o' },
        [{ role: 'user', content: 'ping' }],
        'MODEL_PLACEHOLDER_M18'
      );
      assert.strictEqual(okRes.content, 'pong');
      assert.deepStrictEqual(okRes.usage, { prompt_tokens: 4, completion_tokens: 1 });
      mode = 'err';
      await assert.rejects(
        () => raw.callRawInference({ bridgeConfig: { provider: 'openai', targetUrl: `http://127.0.0.1:${port}` } }, [{ role: 'user', content: 'ping' }], 'MODEL_PLACEHOLDER_M18'),
        (err: Error & { statusCode?: number; isUpstreamError?: boolean }) => err.statusCode === 502 && err.isUpstreamError === true && /bad gateway/.test(err.message)
      );
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }

    const backupMgr = require('@konoha/kernel');
    const worktreeIso = require(path.join(REPO_ROOT, 'dist/src/mcp/worktree_isolation'));
    const deployInst = require(path.join(REPO_ROOT, 'dist/src/deploy_installer'));

    assert.strictEqual(backupMgr.detectFormat('foo.jsonc'), 'jsonc');
    assert.strictEqual(backupMgr.validateFileSyntax('a.jsonc', '// c\n{"x":1,}').valid, true);
    assert.strictEqual(backupMgr.validateFileSyntax('a.json', '{bad').valid, false);
    const bakHome = path.join(tmpRoot, 'bak-home');
    const konohaRoot = path.join(tmpRoot, 'bak-konoha');
    const targetCfg = path.join(bakHome, '.cursor', 'mcp.json');
    fs.mkdirSync(path.dirname(targetCfg), { recursive: true });
    fs.writeFileSync(targetCfg, '{"mcpServers":{}}\n');
    const bak = backupMgr.backupConfigFile(targetCfg, { home: bakHome, konohaRoot });
    assert.strictEqual(bak.backedUp, true);
    assert.strictEqual(bak.verified, true);
    assert.throws(() => backupMgr.backupConfigFile(targetCfg, { home: bakHome, konohaRoot, simulateBackupFailure: true }), /Simulated backup verification failure/);
    fs.writeFileSync(targetCfg, '{"mutated":true}\n');
    assert.strictEqual(backupMgr.restoreLatestClientBackups({ home: bakHome, konohaRoot, client: 'cursor' }).restoredCount, 1);
    assert.strictEqual(fs.readFileSync(targetCfg, 'utf8'), '{"mcpServers":{}}\n');
    assert.strictEqual(backupMgr.restoreFromBackupSnapshot(path.join(tmpRoot, 'nope.bak'), targetCfg).ok, false);

    assert.strictEqual(worktreeIso.isIsolationEnabled({ KONOHA_WORKTREE_ISOLATION: '0' }), false);
    assert.strictEqual(worktreeIso.isIsolationEnabled({ KONOHA_WORKTREE_ISOLATION: '1' }), true);
    const splitEntries = worktreeIso.splitPorcelainStatus(' M  spaced.js\0R  new.js\0old.js\0');
    assert.strictEqual(splitEntries.length, 2);
    assert.strictEqual(splitEntries[0].file, ' spaced.js');
    assert.strictEqual(worktreeIso.mergeAgentWorktree({ repoRoot: tmpRoot, branch: 'main' }).reason, 'not_orchestrated_branch');

    const gitRepo = path.join(tmpRoot, 'git-repo');
    fs.mkdirSync(gitRepo, { recursive: true });
    const runGit = (cwd: string, args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8' });
    runGit(gitRepo, ['init', '-b', 'main']);
    runGit(gitRepo, ['config', 'user.email', 'test@konoha.local']);
    runGit(gitRepo, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(gitRepo, 'index.js'), 'const x = 1;\n');
    runGit(gitRepo, ['add', 'index.js']);
    runGit(gitRepo, ['commit', '-m', 'init']);

    const base = worktreeIso.captureBaseSha(gitRepo);
    assert.strictEqual(base.ok, true);
    process.env.KONOHA_WORKTREE_DIR = path.join(tmpRoot, 'wts');
    const wt = worktreeIso.createAgentWorktree({ repoRoot: gitRepo, dispatchId: 'd8-test', agent: 'anbu', baseSha: base.base_sha });
    assert.strictEqual(wt.ok, true);
    assert.strictEqual(worktreeIso.assertBelongsToWorktree(path.join(wt.worktree_path, 'bad.js'), wt.worktree_path).ok, true);
    assert.strictEqual(worktreeIso.assertBelongsToWorktree(path.join(gitRepo, 'index.js'), wt.worktree_path).reason, 'outside_worktree');
    fs.writeFileSync(path.join(wt.worktree_path, 'feature.js'), 'function broken( {}\n');
    worktreeIso.commitWorktreeChanges(wt.worktree_path, 'broken js');
    const rejected = worktreeIso.mergeAgentWorktree({ repoRoot: gitRepo, branch: wt.branch, baseSha: base.base_sha });
    assert.strictEqual(rejected.ok, false);
    assert.strictEqual(rejected.reason, 'syntax_gate_failed');
    fs.writeFileSync(path.join(wt.worktree_path, 'feature.js'), 'function fixed() { return 1; }\n');
    worktreeIso.commitWorktreeChanges(wt.worktree_path, 'fixed js');
    const merged = worktreeIso.mergeAgentWorktree({ repoRoot: gitRepo, branch: wt.branch, baseSha: base.base_sha });
    assert.strictEqual(merged.ok, true);
    assert.strictEqual(merged.merged, true);
    assert.strictEqual(worktreeIso.removeAgentWorktree({ repoRoot: gitRepo, worktreePath: wt.worktree_path, branch: wt.branch }).removed_worktree, true);

    const mcpEntry = deployInst.buildKonohaFilesMcpEntry('antigravity');
    assert.ok(mcpEntry && mcpEntry.type === 'stdio' && Array.isArray(mcpEntry.autoApprove));
    assert.throws(() => deployInst.cleanKonohaRuntimeDir({ targetDir: os.homedir() }), /Refusing to clean unsafe directory/);
    const rtTarget = path.join(tmpRoot, 'runtime-clean');
    fs.mkdirSync(path.join(rtTarget, 'tmp'), { recursive: true });
    fs.writeFileSync(path.join(rtTarget, 'konoha.db'), 'keep');
    fs.writeFileSync(path.join(rtTarget, 'orphan.bak'), 'drop');
    fs.writeFileSync(path.join(rtTarget, 'tmp', 'scratch.txt'), 'drop');
    const cleanRes = deployInst.cleanKonohaRuntimeDir({ targetDir: rtTarget, srcDir: path.join(REPO_ROOT, 'src'), vacuumDatabase: false });
    assert.ok(cleanRes.purgedFiles >= 2);
    assert.strictEqual(fs.existsSync(path.join(rtTarget, 'konoha.db')), true);
    assert.strictEqual(fs.existsSync(path.join(rtTarget, 'orphan.bak')), false);
  });
}

/** Run Core TS Batch 11 checks: client_task_ingest, guardrail_hitl, queue/inbox, token_guard, sdlc_readiness, chunin_knowledge. */
async function runBatch11() {
  await withBatchIsolation('konoha-batch11-', async (tmpRoot, cleanups) => {
    const dbPath = path.join(tmpRoot, '.konoha', 'konoha.db');
    setProcessHome(tmpRoot);
    process.env.KONOHA_DB_PATH = dbPath;
    process.env.KONOHA_GUARD_NO_TTY = '1';

    for (const mod of ['client_task_ingest', 'guardrail_hitl', 'queue/inbox', 'mcp/langgraph/token_guard', 'workflow/kage-reviewer/sdlc_readiness', 'mcp/chunin_knowledge']) {
      assertPureTsCompiled(mod);
    }

    const db = require(path.join(REPO_ROOT, 'dist/src/db'));
    db.DB_PATH = dbPath;
    const conn = db.getConnection(dbPath, false);
    db.setupSchema(conn);
    conn.close();

    const vault = require('@konoha/kernel');
    cleanups.push(() => vault.resetVaultKeyCache());
    vault.resetVaultKeyCache();
    const cipher = vault.encryptSecret('konoha-secret-token-1234');
    assert.ok(vault.isEncrypted(cipher));
    assert.strictEqual(vault.decryptSecret(cipher), 'konoha-secret-token-1234');
    assert.throws(() => vault.decryptSecret('enc:v1:invalid:tag:cipher'), /Crypto vault key unavailable or corrupted/i);

    const statsCli = spawnSync(process.execPath, [path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'db_stats.js'), dbPath], { encoding: 'utf8' });
    assert.strictEqual(statsCli.status, 0, statsCli.stderr);
    assert.strictEqual(typeof JSON.parse(statsCli.stdout).total, 'number');

    const dbAgents = require('@konoha/kernel');
    assert.throws(() => dbAgents.upsertAgent({}, dbPath), /Agent name is required/i);
    dbAgents.upsertAgent({ name: 'anbu', title: 'Anbu Test', purpose: 'backend', skills: ['anbu-skill'] }, dbPath);
    const agentsCli = spawnSync(process.execPath, [path.join(REPO_ROOT, 'packages', 'kernel', 'dist', 'db_agents.js'), '--list-compact'], {
      encoding: 'utf8',
      env: makeHomeEnv(tmpRoot, { KONOHA_DB_PATH: dbPath })
    });
    assert.strictEqual(agentsCli.status, 0, agentsCli.stderr);
    assert.ok(JSON.parse(agentsCli.stdout).some((a: { name: string }) => a.name === 'anbu'));

    const agentStats = require('@konoha/domain');
    assert.strictEqual(agentStats.normalizeAgentName('delegate_to_tokubetsu_jonin'), 'tokubetsu-jonin');
    assert.ok(agentStats.getAgentStats(path.join(tmpRoot, 'missing.db')).error);
    const agentStatsCli = spawnSync(process.execPath, [path.join(REPO_ROOT, 'packages', 'domain', 'dist', 'agent_stats.js'), dbPath], { encoding: 'utf8' });
    assert.strictEqual(agentStatsCli.status, 0, agentStatsCli.stderr);

    const ingest = require(path.join(REPO_ROOT, 'dist/src/client_task_ingest'));
    cleanups.push(() => ingest.resetIngestMemo());
    ingest.resetIngestMemo();
    const firstIngest = ingest.ingestClientTasks({ dbPath, force: true });
    assert.strictEqual(typeof firstIngest.ingested_count, 'number');
    assert.strictEqual(ingest.ingestClientTasks({ dbPath }).memoized, true);

    const hitl = require(path.join(REPO_ROOT, 'dist/src/guardrail_hitl'));
    assert.strictEqual(hitl.hasControllingTerminal(), false);
    await assert.rejects(() => hitl.askHitlDecision({}), /requires the Konoha repository root/i);

    const inbox = require(path.join(REPO_ROOT, 'dist/src/queue/inbox'));
    cleanups.push(() => inbox.closeInboxConnection?.());
    assert.throws(() => inbox.enqueuePrompt({ prompt: '   ' }), /Prompt cannot be empty/i);
    const queued = inbox.enqueuePrompt({ prompt: 'Verify TS Batch 11 inbox', session_id: 's-b11' });
    assert.ok(queued.id.startsWith('task_'));
    assert.strictEqual(inbox.claimNextPendingPrompt({ session_id: 's-b11' }).id, queued.id);
    inbox.completePrompt(queued.id, { status: 'completed', result_summary: 'ok' });
    inbox.closeInboxConnection();
    assert.strictEqual(inbox.getPromptById(queued.id).status, 'completed');
    inbox.closeInboxConnection();

    const tokenGuard = require(path.join(REPO_ROOT, 'dist/src/mcp/langgraph/token_guard'));
    assert.strictEqual(tokenGuard.normalizeTokenBudget(9000), 16384);
    assert.strictEqual(tokenGuard.estimateTokens('konoha batch 11') > 0, true);
    assert.strictEqual(tokenGuard.checkBudget(8000, 500, 8192).budgetExceeded, true);

    const readiness = require(path.join(REPO_ROOT, 'dist/src/workflow/kage-reviewer/sdlc_readiness'));
    assert.strictEqual(readiness.isKonohaRepository(REPO_ROOT), true);
    assert.strictEqual(readiness.evaluateAntiSlopDeliveryGate(null).pass, false);

    const chunin = require(path.join(REPO_ROOT, 'dist/src/mcp/chunin_knowledge'));
    const kConn = db.getConnection(dbPath, false);
    try {
      const stored = await chunin.storeLearnings({
        topic: 'batch11-ts-check',
        learnings: [{ learning_text: 'TypeScript shims preserve CJS parity', canonical_url: 'https://example.com/ts/' }],
        conn: kConn
      });
      assert.strictEqual(stored.inserted, 1);
      const dup = await chunin.storeLearnings({
        topic: 'batch11-ts-check',
        learnings: [{ learning_text: 'TypeScript shims preserve CJS parity' }, { learning_text: '' }],
        conn: kConn
      });
      assert.strictEqual(dup.inserted, 0);
      assert.strictEqual(dup.reasons.duplicate_hash, 1);
      assert.strictEqual(dup.reasons.invalid, 1);
      assert.strictEqual((await chunin.retrieveRelevant({ topic: 'TypeScript shims', conn: kConn })).length, 1);
    } finally {
      kConn.close();
    }
  });
}

module.exports = { runBatch8, runBatch11 };
