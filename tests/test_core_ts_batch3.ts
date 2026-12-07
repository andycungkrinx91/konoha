#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * tests/test_core_ts_batch3.js
 *
 * Contract and edge-case regression suite for Core TS Batch 3 modules:
 * mcp/workflow_sannin_dispatch, config_access, mcp/project_context_prompt,
 * provider_usage_logger, omp_templates, cursor_rules, provider_sources,
 * and mcp/genin_guard.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

async function checkSanninDispatch(tmpRoot) {
  const dispatch = require(path.join(ROOT, 'dist', 'src', 'mcp', 'workflow_sannin_dispatch'));
  assert.deepStrictEqual(dispatch.dispatchParallelSlices([]), []);
  assert.deepStrictEqual(await dispatch.dispatchParallelSlicesAsync([]), []);

  let envelopeCalled = false;
  const early = await dispatch.runSanninAsync(
    {
      prepare: () => ({ earlyReturn: { halted: true } }),
      buildEnvelopeAsync: async () => {
        envelopeCalled = true;
        return {};
      },
      finalize: () => ({ shouldNotRun: true })
    },
    { prompt: 'test', projectPath: tmpRoot }
  );
  assert.deepStrictEqual(early, { halted: true });
  assert.strictEqual(envelopeCalled, false);

  const finalized = await dispatch.runSanninAsync(
    {
      prepare: () => ({ selectedAgent: 'anbu', resolvedProjPath: tmpRoot, effPrompt: 'fix api', routedSkills: ['anbu-skill'] }),
      prepareAsync: async (prompt, _taskDir, proj) => ({
        selectedAgent: 'anbu',
        resolvedProjPath: proj,
        effPrompt: `async:${prompt}`,
        routedSkills: ['anbu-skill']
      }),
      buildEnvelopeAsync: async (input) => ({ envelopeFor: input.agentName, prompt: input.prompt, skills: input.routedSkills }),
      finalize: (prep, env) => ({ prepAgent: prep.selectedAgent, env })
    },
    { prompt: 'fix api', projectPath: tmpRoot }
  );
  assert.deepStrictEqual(finalized, {
    prepAgent: 'anbu',
    env: { envelopeFor: 'anbu', prompt: 'async:fix api', skills: ['anbu-skill'] }
  });

  await assert.rejects(
    () =>
      dispatch.runSanninAsync(
        {
          prepare: () => ({ selectedAgent: 'genin', resolvedProjPath: tmpRoot, effPrompt: 'scan', routedSkills: [] }),
          buildEnvelopeAsync: async () => {
            throw new Error('envelope failed');
          },
          finalize: () => ({})
        },
        { prompt: 'scan' }
      ),
    /envelope failed/
  );
  console.log('  ok   mcp/workflow_sannin_dispatch');
}

function checkConfigAccess() {
  const cfg = require('@konoha/kernel');
  const pathsMod = cfg.loadBinLib('paths');
  assert.ok(pathsMod && typeof pathsMod.SKILLS_DB_DIR === 'string');
  assert.strictEqual(typeof cfg.getConfigValue('probe_timeout_ms'), 'number');
  assert.strictEqual(cfg.getConfigValue('nonexistent_key_batch3', 'fallback-val'), 'fallback-val');
  assert.throws(
    () => cfg.loadBinLib('nonexistent_module_batch3'),
    /bin\/lib\/nonexistent_module_batch3 is unreachable/
  );

  const envMap = cfg.applyConfigEnv({ env: {}, decrypt: (raw) => raw });
  assert.ok(envMap && typeof envMap === 'object');
  console.log('  ok   config_access');
}

function checkProjectContextPrompt(tmpRoot) {
  const promptMod = require(path.join(ROOT, 'dist', 'src', 'mcp', 'project_context_prompt'));
  const projDir = path.join(tmpRoot, 'proj-ctx');
  fs.mkdirSync(projDir, { recursive: true });

  const base = promptMod.loadBaseProjectContext('anbu', 'fix endpoint', projDir, 'sess-1');
  assert.strictEqual(typeof base, 'string');
  assert.strictEqual(promptMod.readCachedProjectContext('anbu', 'unseen', projDir, 'sess-1'), undefined);

  const first = promptMod.composeProjectContext('anbu', 'fix endpoint', projDir, 'sess-1', '\n[chunk-A]');
  const second = promptMod.composeProjectContext('anbu', 'fix endpoint', projDir, 'sess-1', '\n[chunk-B]');
  assert.strictEqual(second, first, 'cached prefix must stay byte-identical across turns');
  assert.ok(first.endsWith('[chunk-A]'));
  assert.strictEqual(promptMod.readCachedProjectContext('anbu', 'fix endpoint', projDir, 'sess-1'), first);

  const formatted = promptMod.formatProjectContext('anbu', 'fix endpoint', projDir, 'sess-1');
  assert.strictEqual(formatted, first);

  // Fill past CONTEXT_CACHE_MAX (64) to exercise oldest-entry eviction without clearing active keys
  for (let i = 0; i < 70; i += 1) {
    promptMod.composeProjectContext('anbu', `evict-${i}`, projDir, 'sess-evict', '');
  }
  assert.strictEqual(promptMod.readCachedProjectContext('anbu', 'evict-0', projDir, 'sess-evict'), undefined);
  assert.ok(typeof promptMod.readCachedProjectContext('anbu', 'evict-69', projDir, 'sess-evict') === 'string');
  console.log('  ok   mcp/project_context_prompt');
}

function checkProviderUsageLogger() {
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

  const tmpFail = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-batch3-fail-'));
  try {
    const blocker = path.join(tmpFail, 'file_blocker');
    fs.writeFileSync(blocker, 'x', 'utf8');
    const failClosed = logger.recordProviderUsage(
      { source: 'gateway', usage: { prompt_tokens: 10, completion_tokens: 5 } },
      path.join(blocker, 'bad', 'usage.db')
    );
    assert.strictEqual(failClosed.recorded, false);
    assert.strictEqual(failClosed.reason, 'write_failed');
  } finally {
    rmSyncWithRetry(tmpFail, { recursive: true, force: true });
  }
  console.log('  ok   provider_usage_logger');
}

function checkOmpTemplatesAndCursorRules() {
  const omp = require(path.join(ROOT, 'dist', 'src', 'omp_templates'));
  const addendum = omp.buildOmpWorkflowAddendum();
  assert.ok(addendum.includes('Project-Specific Design Mandate'));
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
  assert.ok(md.includes('generated_by: konoha'));
  assert.ok(md.includes('spawns: none'));
  assert.ok(md.includes('Operate strictly as @anbu'));

  const cursor = require(path.join(ROOT, 'dist', 'src', 'cursor_rules'));
  assert.strictEqual(cursor.CURSOR_FALLBACK_MODEL, 'inherit');
  assert.strictEqual(cursor.adaptInstructionsForCursor(null), '');
  assert.strictEqual(
    cursor.adaptInstructionsForCursor('Use view_file, write_to_file, and run_command.'),
    'Use Read, Write/StrReplace, and Shell.'
  );
  assert.strictEqual(cursor.resolveCursorModel({ cursorFallbackModel: 'gpt-5' }), 'gpt-5');
  assert.strictEqual(cursor.resolveCursorModel({}), 'inherit');

  const subMd = cursor.generateCursorSubagent({
    name: 'genin',
    description: 'Explorer',
    skills: ['genin-skill'],
    instructions: "Log: 'Exploring'. Use view_file."
  });
  assert.ok(subMd.includes('readonly: true'));
  assert.ok(subMd.includes('konoha.use_skills({ skills: ["genin-skill"] })'));
  assert.ok(subMd.includes('Use Read.'));

  const ruleMd = cursor.generateCursorRule([{ name: 'anbu', title: 'Backend' }]);
  assert.ok(ruleMd.includes('**@anbu**: Backend, DevOps & Security'));
  const customRuleMd = cursor.generateCursorRule([], '# Custom Cursor Rule\n');
  assert.ok(customRuleMd.includes('# Custom Cursor Rule'));
  console.log('  ok   omp_templates and cursor_rules');
}

async function checkProviderSources() {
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

  const remoteRes = await sources.probeOpenAiCompatibleEndpoint(8080, 'example.com');
  assert.deepStrictEqual(remoteRes, { ok: false, error: 'non_loopback_host', data: [] });

  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ id: 'local-model' }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const live = await sources.probeOpenAiCompatibleEndpoint(port, '127.0.0.1', { timeoutMs: 2000 });
    assert.strictEqual(live.ok, true);
    assert.deepStrictEqual(live.data, [{ id: 'local-model', owned_by: null }]);
  } finally {
    await new Promise((r) => server.close(r));
  }

  const closedRes = await sources.probeOpenAiCompatibleEndpoint(port, '127.0.0.1', { timeoutMs: 1000 });
  assert.strictEqual(closedRes.ok, false);

  assert.deepStrictEqual(
    sources.findCredentialLeaks({ ok: true, nested: [{ api_key: 'sk-test', safe: 'ok' }] }),
    ['nested.0.api_key']
  );
  console.log('  ok   provider_sources');
}

function checkGeninGuard() {
  const guard = require(path.join(ROOT, 'dist', 'src', 'mcp', 'genin_guard'));
  assert.strictEqual(guard.GENIN_CODE_INDEX_MAX_FILES, 5000);
  assert.strictEqual(guard.GENIN_CODE_INDEX_TIMEOUT_MS, 30000);
  assert.strictEqual(guard.normalizeAgentName('@Tokubetsu_Jonin'), 'tokubetsu-jonin');
  assert.strictEqual(guard.normalizeAgentName(null), '');

  const prev = process.env.KONOHA_DISPATCH_AGENT;
  try {
    delete process.env.KONOHA_DISPATCH_AGENT;
    assert.strictEqual(guard.resolveAgentIdentity({ agent: 'anbu' }, () => 'genin'), 'genin');
    assert.strictEqual(guard.resolveAgentIdentity({ agent: 'akatsuki' }, () => 'anbu'), 'anbu');
    assert.strictEqual(guard.resolveAgentIdentity({ agent: 'akatsuki' }, () => 'akatsuki'), 'akatsuki');

    const deniedGenin = guard.checkGeninToolAccess('document_create', { agent: 'anbu' }, () => 'genin');
    assert.strictEqual(deniedGenin.allowed, false);
    assert.match(deniedGenin.error, /strict read-only mode/);

    const deniedAdvisor = guard.checkGeninToolAccess('aislop_fix', {}, () => 'advisor');
    assert.strictEqual(deniedAdvisor.allowed, false);

    const allowedAnbu = guard.checkGeninToolAccess('document_create', { agent: 'anbu' }, () => 'anbu');
    assert.strictEqual(allowedAnbu.allowed, true);
  } finally {
    if (prev === undefined) delete process.env.KONOHA_DISPATCH_AGENT;
    else process.env.KONOHA_DISPATCH_AGENT = prev;
  }

  assert.deepStrictEqual(
    guard.applyGeninCodeIndexBounds('code_index', { root: '.', max_files: 99999, timeout_ms: -1 }, 'genin'),
    { root: '.', max_files: 5000, timeout_ms: 30000 }
  );
  const unbounded = { root: '.', max_files: 99999 };
  assert.strictEqual(guard.applyGeninCodeIndexBounds('code_index', unbounded, 'anbu'), unbounded);
  console.log('  ok   mcp/genin_guard');
}

async function main() {
  console.log('Running test_core_ts_batch3.js...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-batch3-'));
  try {
    await checkSanninDispatch(tmpRoot);
    checkConfigAccess();
    checkProjectContextPrompt(tmpRoot);
    checkProviderUsageLogger();
    checkOmpTemplatesAndCursorRules();
    await checkProviderSources();
    checkGeninGuard();
    console.log('\nPASS test_core_ts_batch3 (all 7 check groups passed)');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
