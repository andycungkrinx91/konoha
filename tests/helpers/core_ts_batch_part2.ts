'use strict';

/**
 * Core TS batch behavioral checks — Part 2 (Batches 3 and 4).
 */

const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { writeFakeCli } = require('./fake_cli.ts');
const {
  REPO_ROOT,
  withBatchIsolation,
  encodeRgbaPng
} = require('./core_ts_batch_shared.ts');

/** Run Core TS Batch 3 checks: sannin_dispatch, config_access, project_context_prompt, usage_logger, templates, sources, genin_guard. */
async function runBatch3() {
  await withBatchIsolation('konoha-batch3-', async (tmpRoot) => {
    const dispatch = require(path.join(REPO_ROOT, 'dist/src/mcp/workflow_sannin_dispatch'));
    assert.deepStrictEqual(dispatch.dispatchParallelSlices([]), []);
    assert.deepStrictEqual(await dispatch.dispatchParallelSlicesAsync([]), []);

    let envelopeCalled = false;
    const early = await dispatch.runSanninAsync(
      {
        prepare: () => ({ earlyReturn: { halted: true } }),
        buildEnvelopeAsync: async () => { envelopeCalled = true; return {}; },
        finalize: () => ({ shouldNotRun: true })
      },
      { prompt: 'test', projectPath: tmpRoot }
    );
    assert.deepStrictEqual(early, { halted: true });
    assert.strictEqual(envelopeCalled, false);

    const finalized = await dispatch.runSanninAsync(
      {
        prepare: () => ({ selectedAgent: 'anbu', resolvedProjPath: tmpRoot, effPrompt: 'fix api', routedSkills: ['anbu-skill'] }),
        prepareAsync: async (prompt: string, _taskDir: string, proj: string) => ({
          selectedAgent: 'anbu', resolvedProjPath: proj, effPrompt: `async:${prompt}`, routedSkills: ['anbu-skill']
        }),
        buildEnvelopeAsync: async (input: { agentName: string; prompt: string; routedSkills: string[] }) => ({
          envelopeFor: input.agentName, prompt: input.prompt, skills: input.routedSkills
        }),
        finalize: (prep: { selectedAgent: string }, env: unknown) => ({ prepAgent: prep.selectedAgent, env })
      },
      { prompt: 'fix api', projectPath: tmpRoot }
    );
    assert.deepStrictEqual(finalized, {
      prepAgent: 'anbu',
      env: { envelopeFor: 'anbu', prompt: 'async:fix api', skills: ['anbu-skill'] }
    });

    await assert.rejects(
      () => dispatch.runSanninAsync(
        {
          prepare: () => ({ selectedAgent: 'genin', resolvedProjPath: tmpRoot, effPrompt: 'scan', routedSkills: [] }),
          buildEnvelopeAsync: async () => { throw new Error('envelope failed'); },
          finalize: () => ({})
        },
        { prompt: 'scan' }
      ),
      /envelope failed/
    );

    const cfg = require('@konoha/kernel');
    const pathsMod = cfg.loadBinLib('paths');
    assert.ok(pathsMod && typeof pathsMod.SKILLS_DB_DIR === 'string');
    assert.strictEqual(typeof cfg.getConfigValue('probe_timeout_ms'), 'number');
    assert.strictEqual(cfg.getConfigValue('nonexistent_key_batch3', 'fallback-val'), 'fallback-val');
    assert.throws(() => cfg.loadBinLib('nonexistent_module_batch3'), /bin\/lib\/nonexistent_module_batch3 is unreachable/);
    const envMap = cfg.applyConfigEnv({ env: {}, decrypt: (raw: string) => raw });
    assert.ok(envMap && typeof envMap === 'object');

    const promptMod = require(path.join(REPO_ROOT, 'dist/src/mcp/project_context_prompt'));
    const projDir = path.join(tmpRoot, 'proj-ctx');
    fs.mkdirSync(projDir, { recursive: true });
    assert.strictEqual(typeof promptMod.loadBaseProjectContext('anbu', 'fix endpoint', projDir, 'sess-1'), 'string');
    assert.strictEqual(promptMod.readCachedProjectContext('anbu', 'unseen', projDir, 'sess-1'), undefined);

    const first = promptMod.composeProjectContext('anbu', 'fix endpoint', projDir, 'sess-1', '\n[chunk-A]');
    const second = promptMod.composeProjectContext('anbu', 'fix endpoint', projDir, 'sess-1', '\n[chunk-B]');
    assert.strictEqual(second, first, 'cached prefix must stay byte-identical across turns');
    assert.ok(first.endsWith('[chunk-A]'));
    assert.strictEqual(promptMod.readCachedProjectContext('anbu', 'fix endpoint', projDir, 'sess-1'), first);
    assert.strictEqual(promptMod.formatProjectContext('anbu', 'fix endpoint', projDir, 'sess-1'), first);

    for (let i = 0; i < 70; i += 1) {
      promptMod.composeProjectContext('anbu', `evict-${i}`, projDir, 'sess-evict', '');
    }
    assert.strictEqual(promptMod.readCachedProjectContext('anbu', 'evict-0', projDir, 'sess-evict'), undefined);
    assert.strictEqual(typeof promptMod.readCachedProjectContext('anbu', 'evict-69', projDir, 'sess-evict'), 'string');

    const logger = require('@konoha/kernel');
    assert.deepStrictEqual(logger.PROVIDER_USAGE_SOURCES, { GATEWAY: 'gateway', TOOL_CALL: 'tool_call' });
    const missing = logger.recordProviderUsage({ source: 'gateway', usage: null });
    assert.strictEqual(missing.recorded, false);
    assert.ok(missing.reason);
    const ok = logger.recordProviderUsage({
      source: 'gateway',
      usage: { prompt_tokens: 120, completion_tokens: 30 },
      provider: 'openai',
      model: 'gpt-5',
      client: 'cursor',
      bridgeName: 'default',
      stream: false
    });
    assert.strictEqual(ok.recorded, true);

    const blocker = path.join(tmpRoot, 'file_blocker');
    fs.writeFileSync(blocker, 'x', 'utf8');
    const failClosed = logger.recordProviderUsage(
      { source: 'gateway', usage: { prompt_tokens: 10, completion_tokens: 5 } },
      path.join(blocker, 'bad', 'usage.db')
    );
    assert.strictEqual(failClosed.recorded, false);
    assert.strictEqual(failClosed.reason, 'write_failed');

    const omp = require(path.join(REPO_ROOT, 'dist/src/omp_templates'));
    assert.ok(omp.buildOmpWorkflowAddendum().includes('Project-Specific Design Mandate'));
    const managed = omp.buildOmpManagedContract();
    assert.ok(managed.includes('<!-- KONOHA-CONTRACT-END -->'));
    assert.ok(managed.includes('Konoha Workflow Mandate (OMP)'));
    const geninTools = omp.buildOmpSubagentTools({ name: 'genin' });
    assert.ok(!geninTools.includes('write'));
    assert.ok(!geninTools.includes('mcp__konoha__document_create'));
    assert.ok(!geninTools.includes('mcp__aislop__aislop_fix'));
    const sanninTools = omp.buildOmpSubagentTools({ name: 'sannin' });
    assert.ok(sanninTools.includes('task'));
    assert.ok(sanninTools.includes('mcp__aislop__aislop_fix'));
    const md = omp.generateOmpSubagentMd({ name: 'anbu', description: 'Backend specialist', instructions: '' });
    assert.ok(md.includes('generated_by: konoha') && md.includes('spawns: none') && md.includes('Operate strictly as @anbu'));

    const cursor = require(path.join(REPO_ROOT, 'dist/src/cursor_rules'));
    assert.strictEqual(cursor.CURSOR_FALLBACK_MODEL, 'inherit');
    assert.strictEqual(cursor.adaptInstructionsForCursor(null), '');
    assert.strictEqual(
      cursor.adaptInstructionsForCursor('Use view_file, write_to_file, and run_command.'),
      'Use Read, Write/StrReplace, and Shell.'
    );
    assert.strictEqual(cursor.resolveCursorModel({ cursorFallbackModel: 'gpt-5' }), 'gpt-5');
    assert.strictEqual(cursor.resolveCursorModel({}), 'inherit');
    const subMd = cursor.generateCursorSubagent({
      name: 'genin', description: 'Explorer', skills: ['genin-skill'], instructions: "Log: 'Exploring'. Use view_file."
    });
    assert.ok(subMd.includes('readonly: true') && subMd.includes('konoha.use_skills({ skills: ["genin-skill"] })') && subMd.includes('Use Read.'));
    assert.ok(cursor.generateCursorRule([{ name: 'anbu', title: 'Backend' }]).includes('**@anbu**: Backend, DevOps & Security'));
    assert.ok(cursor.generateCursorRule([], '# Custom Cursor Rule\n').includes('# Custom Cursor Rule'));

    const sources = require('@konoha/kernel').providerSources;
    assert.strictEqual(typeof sources.PROBE_TIMEOUT_MS, 'number');
    assert.strictEqual(sources.isLoopbackHost('LOCALHOST'), true);
    assert.strictEqual(sources.isLoopbackHost('127.0.0.1'), true);
    assert.strictEqual(sources.isLoopbackHost('example.com'), false);
    assert.strictEqual(sources.parseModelsPayload('{}', 500).ok, false);
    assert.strictEqual(sources.parseModelsPayload('not-json', 200).error, 'invalid_json');
    assert.deepStrictEqual(
      sources.parseModelsPayload(JSON.stringify({ data: [{ id: 'm1', owned_by: 'o1' }, { id: '' }] }), 200),
      { ok: true, statusCode: 200, data: [{ id: 'm1', owned_by: 'o1' }] }
    );
    assert.deepStrictEqual(await sources.probeOpenAiCompatibleEndpoint(8080, 'example.com'), { ok: false, error: 'non_loopback_host', data: [] });

    const server = http.createServer((req: { url: string }, res: { writeHead: (c: number, h?: Record<string, string>) => void; end: (s?: string) => void }) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: [{ id: 'local-model' }] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = server.address().port;
    try {
      const live = await sources.probeOpenAiCompatibleEndpoint(port, '127.0.0.1', { timeoutMs: 2000 });
      assert.strictEqual(live.ok, true);
      assert.deepStrictEqual(live.data, [{ id: 'local-model', owned_by: null }]);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
    assert.strictEqual((await sources.probeOpenAiCompatibleEndpoint(port, '127.0.0.1', { timeoutMs: 1000 })).ok, false);
    assert.deepStrictEqual(sources.findCredentialLeaks({ ok: true, nested: [{ api_key: 'sk-test', safe: 'ok' }] }), ['nested.0.api_key']);

    const guard = require(path.join(REPO_ROOT, 'dist/src/mcp/genin_guard'));
    assert.strictEqual(guard.GENIN_CODE_INDEX_MAX_FILES, 5000);
    assert.strictEqual(guard.GENIN_CODE_INDEX_TIMEOUT_MS, 30000);
    assert.strictEqual(guard.normalizeAgentName('@Tokubetsu_Jonin'), 'tokubetsu-jonin');
    assert.strictEqual(guard.normalizeAgentName(null), '');
    delete process.env.KONOHA_DISPATCH_AGENT;
    assert.strictEqual(guard.resolveAgentIdentity({ agent: 'anbu' }, () => 'genin'), 'genin');
    assert.strictEqual(guard.resolveAgentIdentity({ agent: 'akatsuki' }, () => 'anbu'), 'anbu');
    assert.strictEqual(guard.resolveAgentIdentity({ agent: 'akatsuki' }, () => 'akatsuki'), 'akatsuki');
    const deniedGenin = guard.checkGeninToolAccess('document_create', { agent: 'anbu' }, () => 'genin');
    assert.strictEqual(deniedGenin.allowed, false);
    assert.match(deniedGenin.error, /strict read-only mode/);
    assert.strictEqual(guard.checkGeninToolAccess('aislop_fix', {}, () => 'advisor').allowed, false);
    assert.strictEqual(guard.checkGeninToolAccess('document_create', { agent: 'anbu' }, () => 'anbu').allowed, true);
    assert.deepStrictEqual(
      guard.applyGeninCodeIndexBounds('code_index', { root: '.', max_files: 99999, timeout_ms: -1 }, 'genin'),
      { root: '.', max_files: 5000, timeout_ms: 30000 }
    );
    const unbounded = { root: '.', max_files: 99999 };
    assert.strictEqual(guard.applyGeninCodeIndexBounds('code_index', unbounded, 'anbu'), unbounded);
  });
}

/** Run Core TS Batch 4 checks: stream_usage, tool_payload, raster_decoder, chromium_utils, vector, rtk, orphan, sqlite, runtime, router, safety. */
async function runBatch4() {
  await withBatchIsolation('konoha-core-ts-b4-', async (tmpRoot, cleanups) => {
    const su = require(path.join(REPO_ROOT, 'dist/src/bridge/stream_usage'));
    assert.strictEqual(su.supportsStreamUsage(null), false);
    assert.strictEqual(su.supportsStreamUsage({ provider: 'openai' }), true);
    assert.strictEqual(su.supportsStreamUsage({ provider: 'openai', supportsStreamUsage: false }), false);
    assert.strictEqual(su.supportsStreamUsage({ provider: 'custom' }, 'openai,custom'), true);
    assert.strictEqual(su.supportsStreamUsage({ provider: 'antigravity-extension' }), false);

    const tp = require(path.join(REPO_ROOT, 'dist/src/bridge/tool_payload'));
    assert.strictEqual(tp.resolveMaxToolOutputChars({ maxToolOutputChars: 1234 }), 1234);
    const deduped = tp.dedupeToolDefinitions([
      { function: { name: 'a' } }, { function: {} }, { function: { name: 'a' } }, { function: { name: 'b' } }
    ]);
    assert.deepStrictEqual(deduped.map((t: { function: { name: string } }) => t.function.name), ['a', 'b']);
    assert.strictEqual(tp.compactJsonOutput(JSON.stringify({ data: 'x'.repeat(600), nested: { ok: true } }, null, 2)).changed, true);
    assert.strictEqual(tp.compactJsonOutput('{not json'.repeat(80)).changed, false);
    const capped = tp.capToolOutputs([{ role: 'user', content: 'keep unchanged' }, { role: 'tool', content: 'a'.repeat(1200) }], { maxToolOutputChars: 500 });
    assert.strictEqual(capped[0].content, 'keep unchanged');
    assert.ok(capped[1].content.length <= 500 && capped._toolOutputStats.truncated === 1);
    assert.deepStrictEqual(tp.measurePayload(null), { toolsBytes: 0, messagesBytes: 0, systemBytes: 0, estimatedTokens: 0 });

    const { decodeRasterToPixels } = require(path.join(REPO_ROOT, 'dist/src/mcp/three_asset/raster_decoder'));
    await assert.rejects(() => decodeRasterToPixels(path.join(tmpRoot, 'missing.png')), /File not found/);
    const badPng = path.join(tmpRoot, 'bad.png');
    fs.writeFileSync(badPng, Buffer.from('not-png'));
    await assert.rejects(() => decodeRasterToPixels(badPng), /Invalid PNG/);
    const goodPng = path.join(tmpRoot, 'px.png');
    fs.writeFileSync(goodPng, encodeRgbaPng(1, 1, Buffer.from([12, 34, 56, 255])));
    const decoded = await decodeRasterToPixels(goodPng);
    assert.strictEqual(decoded.width, 1);
    assert.strictEqual(decoded.height, 1);
    assert.deepStrictEqual(Array.from(decoded.rgba), [12, 34, 56, 255]);

    const cu = require(path.join(REPO_ROOT, 'dist/src/workflow/tokubetsu-scribe/chromium_utils'));
    assert.strictEqual(cu.escapeHtml('<a & "b">\'c\''), '&lt;a &amp; &quot;b&quot;&gt;&#39;c&#39;');
    assert.strictEqual(cu.escapeHtml(null), '');
    const actions: string[] = [];
    await cu.setupOfflineInterception({
      async route(_pat: unknown, handler: (r: { request: () => { url: () => string }; continue: () => Promise<void>; abort: () => Promise<void> }) => Promise<void>) {
        await handler({ request: () => ({ url: () => 'data:text/plain,ok' }), continue: async () => { actions.push('continue'); }, abort: async () => { actions.push('abort'); } });
        await handler({ request: () => ({ url: () => 'https://example.com' }), continue: async () => { actions.push('continue'); }, abort: async () => { actions.push('abort'); } });
      }
    });
    assert.deepStrictEqual(actions, ['continue', 'abort']);

    const vec = require('@konoha/kernel').vectorExtension;
    assert.strictEqual(vec.getPlatformTag('win32', 'amd64'), 'windows-x64');
    assert.deepStrictEqual(vec.getPlatformAssetInfo('darwin', 'arm64'), [`vector-macos-arm64-${vec.SQLITE_VECTOR_VERSION}.tar.gz`, 'vector.dylib']);
    assert.deepStrictEqual(vec.getPlatformAssetInfo('plan9', 'mips'), [null, null]);
    assert.strictEqual(vec.enableLoadExtensionSafe(null), false);
    let loadedArg: unknown = null;
    assert.strictEqual(vec.enableLoadExtensionSafe({ loadExtension: (x: unknown) => { loadedArg = x; } }), true);
    assert.strictEqual(loadedArg, '');

    const rtkInst = require(path.join(REPO_ROOT, 'dist/src/rtk_installer'));
    process.env.PATH = tmpRoot;
    process.env.KONOHA_SKIP_RTK_INSTALL = '1';
    assert.deepStrictEqual(rtkInst.ensureRtkInstalled(true), { ok: false, reason: 'skipped' });
    delete process.env.KONOHA_SKIP_RTK_INSTALL;
    writeFakeCli(tmpRoot, 'rtk', { exitCode: 0 });
    assert.strictEqual(rtkInst.isRtkInstalled(), true);
    assert.deepStrictEqual(rtkInst.ensureRtkInstalled(true), { ok: true, reason: 'already-installed' });
    assert.deepStrictEqual(rtkInst.refreshRtk(true), { ok: true, reason: 'already-installed' });

    const guard = require('@konoha/kernel');
    assert.strictEqual(guard.pidAlive(process.pid), true);
    assert.strictEqual(guard.pidAlive(-1), false);
    assert.strictEqual(guard.readPidFile(path.join(tmpRoot, 'missing.pid')), null);
    const pidFile = path.join(tmpRoot, 'good.pid');
    fs.writeFileSync(pidFile, '98765');
    assert.strictEqual(guard.readPidFile(pidFile), 98765);

    const Database = require('@konoha/kernel').SqliteDatabase;
    assert.strictEqual(Database.Database, Database);
    assert.strictEqual(typeof Database.normalizeRow, 'function');
    assert.throws(() => new Database(path.join(tmpRoot, 'nope.db'), { fileMustExist: true }), /unable to open database file/);
    const sqlDb = new Database(':memory:');
    try {
      assert.throws(() => sqlDb.loadExtension(''), TypeError);
      sqlDb.exec('CREATE TABLE t (k TEXT, b BLOB)');
      sqlDb.prepare('INSERT INTO t VALUES (@k, @b)').run({ k: 'a', b: new Uint8Array([1, 2]), extra: 'ignored' });
      const row = sqlDb.prepare('SELECT k, b FROM t').get();
      assert.strictEqual(row.k, 'a');
      assert.ok(Buffer.isBuffer(row.b));
    } finally {
      sqlDb.close();
    }

    const rr = require('@konoha/kernel');
    assert.deepStrictEqual(rr.parseNodeVersion('v24.2.1'), { major: 24, minor: 2, patch: 1 });
    assert.strictEqual(rr.parseNodeVersion('bad'), null);
    assert.strictEqual(rr.isNodeVersionCompatible('v22.0.0', 24, 0), false);
    assert.strictEqual(rr.isNodeVersionCompatible('v24.1.0', 24, 0), true);
    const envOut = rr.resolveCompatibleNodeEnv({ PATH: '/bin' });
    assert.ok(envOut.nodePath && envOut.env.KONOHA_NODE === envOut.nodePath);

    const server = http.createServer((_req: unknown, res: { writeHead: (c: number, h: Record<string, string>) => void; end: (s: string) => void }) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: '9router/test-model', owned_by: 'test' }, { id: '9router-test-model' }] }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const port = server.address().port;
    const nr = require(path.join(REPO_ROOT, 'dist/src/nine_router'));
    const discovered = await nr.discover9RouterModels({ port, host: '127.0.0.1' });
    assert.deepStrictEqual(discovered.map((m: { id: string }) => m.id), ['9router-test-model']);
    const gr = require(path.join(REPO_ROOT, 'dist/src/bridge/gateway_router'));
    assert.deepStrictEqual(
      gr.sanitizeForwardHeaders({ Authorization: 'secret', Cookie: 'x', 'X-Custom': ['a', 'b'], 'Accept-Encoding': 'gzip' }),
      { 'X-Custom': 'a, b' }
    );
    const bigReq = new EventEmitter();
    bigReq.destroy = () => {};
    await assert.rejects(() => {
      const p = gr.readBody(bigReq, 4);
      bigReq.emit('data', Buffer.from('12345'));
      return p;
    }, /PAYLOAD_TOO_LARGE/);
    const resolved = await gr.resolveBridgeAndModel('custom-m', new Map([['custom', { bridgeConfig: { port } }]]));
    assert.strictEqual(resolved.bridgeName, 'custom');
    assert.strictEqual(resolved.targetModel, 'm');

    const safety = require('@konoha/domain').agentFileSafety;
    assert.strictEqual(safety.isReadOnlyAgent('genin'), true);
    assert.strictEqual(safety.isReadOnlyAgent({ name: 'custom', constraints: 'Strict read-only mode' }), true);
    assert.strictEqual(safety.isRouterAgent('sannin'), true);
    const customRule = path.join(tmpRoot, 'custom.md');
    fs.writeFileSync(customRule, '# User Custom Rule\nkeep me\n', 'utf8');
    const conflict = safety.writeManagedFileSafe(customRule, '# Overwrite\n', { silent: true });
    assert.strictEqual(conflict.status, 'conflict');
    assert.ok(fs.existsSync(`${customRule}.konoha-backup`) && fs.existsSync(`${customRule}.konoha-proposed`));
    const snaps = safety.snapshotNonKonohaRuleFiles([customRule]);
    fs.writeFileSync(customRule, '# Mutated externally\n', 'utf8');
    safety.restoreNonKonohaRuleFiles(snaps);
    assert.strictEqual(fs.readFileSync(customRule, 'utf8'), '# User Custom Rule\nkeep me\n');
  });
}

module.exports = { runBatch3, runBatch4 };
