#!/usr/bin/env node
'use strict';

/**
 * Per-module regression and behavioral tests for Core TS Batch 9:
 *  - src/bridge/handlers/gemini
 *  - src/config_merger
 *  - src/soul_sync
 *  - src/global_skill_sync
 *  - src/vector_pipeline
 *  - src/mcp/three_asset/blender_refiner
 *  - src/deploy_utils
 */

const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

async function testBridgeGeminiAndConfigMerger(tmpRoot) {
  const gemini = require(path.join(ROOT, 'dist', 'src', 'bridge', 'handlers', 'gemini'));
  const merger = require(path.join(ROOT, 'dist', 'src', 'config_merger'));

  const emptyReq = new EventEmitter();
  emptyReq.url = '/v1beta/models/gemini-2.5-flash:generateContent';
  emptyReq.destroy = () => {};
  process.nextTick(() => {
    emptyReq.emit('data', Buffer.from('{bad-json'));
    emptyReq.emit('end');
  });
  let statusCode = 0;
  let body = '';
  const mockRes = {
    headersSent: false,
    writableEnded: false,
    setHeader() {},
    writeHead(code) { statusCode = code; this.headersSent = true; },
    write() { return true; },
    end(chunk) { if (chunk !== undefined) body += String(chunk); this.writableEnded = true; }
  };
  await gemini.handleGeminiGenerateContent(
    {
      requestedModel: 'gemini-2.5-flash',
      lastResponseTimestamp: 0,
      MIN_REQUEST_INTERVAL_MS: 0,
      chatRequestsInFlight: 0,
      MAX_CONCURRENT_REQUESTS: 4
    },
    emptyReq,
    mockRes
  );
  assert.strictEqual(statusCode, 400);
  assert.ok(body.includes('Invalid JSON'), 'gemini handler must reject malformed JSON with 400');

  const cfgPath = path.join(tmpRoot, 'merge', 'settings.json');
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, '{"userSetting": true}\n', 'utf8');
  const mergeRes = merger.mergeJsonConfigFile(cfgPath, { konohaFlag: 1 }, { home: tmpRoot, client: 'cursor', scope: 'global' });
  assert.strictEqual(mergeRes.ok, true);
  const merged = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  assert.strictEqual(merged.userSetting, true);
  assert.strictEqual(merged.konohaFlag, 1);

  const patchConflict = merger.applyTargetedTextPatch('line1-user\n', 'line1\n', 'line1-konoha\n');
  assert.strictEqual(patchConflict.conflict, true);
  console.log('  ok   bridge/handlers/gemini and config_merger');
}

function testSoulAndGlobalSkillSync(tmpRoot) {
  const soulSync = require(path.join(ROOT, 'dist', 'src', 'soul_sync'));
  const gss = require(path.join(ROOT, 'dist', 'src', 'global_skill_sync'));

  assert.ok(fs.existsSync(soulSync.resolveSoulSource()), 'resolveSoulSource must resolve SOUL.md from dist');
  const soulHome = path.join(tmpRoot, 'soul-home');
  const firstSoul = soulSync.syncSoulAcrossClients({ home: soulHome, silent: true });
  assert.ok(firstSoul.appended >= 1);

  const syncHome = path.join(tmpRoot, 'gss-home');
  const templatesRoot = gss.resolveCanonicalTemplatesRoot();
  assert.ok(fs.existsSync(templatesRoot), 'resolveCanonicalTemplatesRoot must locate src/templates/skills');
  const first = gss.syncAllGlobalClientSkills({ home: syncHome, clients: ['codex'] });
  assert.strictEqual(first.ok, true);
  assert.ok(first.installed > 0);
  const second = gss.syncAllGlobalClientSkills({ home: syncHome, clients: ['codex'] });
  assert.strictEqual(second.installed, 0);
  assert.ok(second.unchanged > 0);

  const userSkillPath = path.join(syncHome, '.codex', 'skills', 'anbu-skill', 'SKILL.md');
  fs.writeFileSync(userSkillPath, '# My own custom skill without konoha markers\n', 'utf8');
  const manifest = require(path.join(ROOT, 'dist', 'src', 'config_backup_manager')).loadOwnershipManifest({ home: syncHome });
  delete manifest.files[path.resolve(userSkillPath)];
  const skippedRes = gss.syncSingleManagedResource(
    {
      destPath: userSkillPath,
      templateContent: '# Updated\n',
      templateSha256: 'deadbeef',
      meta: { client: 'codex', topSkill: 'anbu-skill', relPath: 'anbu-skill/SKILL.md', sha256: 'deadbeef' }
    },
    manifest,
    { home: syncHome }
  );
  assert.strictEqual(skippedRes.action, 'skipped_existing_user_file');
  console.log('  ok   soul_sync and global_skill_sync');
}

async function testVectorPipelineAndBlenderRefinerAndDeployUtils(tmpRoot) {
  const vp = require(path.join(ROOT, 'dist', 'src', 'vector_pipeline'));
  const prevSem = process.env.KONOHA_SEMANTIC_SEARCH;
  process.env.KONOHA_SEMANTIC_SEARCH = '0';
  try {
    const st = vp.getRuntimeStatus();
    assert.strictEqual(st.enabled, false);
    assert.strictEqual(vp.isSemanticCapable(), false);
    assert.strictEqual(vp.isSemanticSearchEnabled(), false);
    assert.ok(Math.abs(vp.cosineSimilarity([1, 0], [1, 0]) - 1) < 1e-6);
    assert.strictEqual(vp.cosineSimilarity([], [1]), 0);
    await assert.rejects(
      () => vp.embedBatch(['hello']),
      (err) => err instanceof vp.EmbeddingRuntimeUnavailableError && err.code === 'EMBEDDING_RUNTIME_UNAVAILABLE'
    );
    await assert.rejects(
      () => vp.rerank('q', ['doc']),
      (err) => err instanceof vp.EmbeddingRuntimeUnavailableError
    );
  } finally {
    if (prevSem === undefined) delete process.env.KONOHA_SEMANTIC_SEARCH;
    else process.env.KONOHA_SEMANTIC_SEARCH = prevSem;
  }

  const refiner = require(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'blender_refiner'));
  assert.ok(fs.existsSync(refiner.WORKER_SCRIPT), `blender_refiner.WORKER_SCRIPT must exist on disk: ${refiner.WORKER_SCRIPT}`);
  const cfg = refiner.buildWorkerConfig({
    baseGlbPath: path.join(tmpRoot, 'base.glb'),
    intermediateDir: path.join(tmpRoot, 'inter'),
    stagingDir: path.join(tmpRoot, 'stage'),
    requestedComputeMode: 'cpu'
  });
  assert.strictEqual(cfg.compute_mode, 'cpu');
  assert.strictEqual(refiner.resolveResultOutcome({ success: false }).code, 1);
  const missingGlbRes = await refiner.executeLiveAgenticBlenderSession({
    baseGlbPath: path.join(tmpRoot, 'does-not-exist.glb'),
    intermediateDir: path.join(tmpRoot, 'inter2'),
    stagingDir: path.join(tmpRoot, 'stage2'),
    jobId: 'b9-missing-glb'
  });
  assert.strictEqual(missingGlbRes.success, false);
  assert.strictEqual(missingGlbRes.mode, 'missing_base_glb');

  const deployUtils = require(path.join(ROOT, 'dist', 'src', 'deploy_utils'));
  assert.strictEqual(deployUtils.isKonohaRepository(ROOT), true);
  assert.strictEqual(deployUtils.isKonohaRepository(tmpRoot), false);
  const extProj = path.join(tmpRoot, 'ext-proj');
  fs.mkdirSync(extProj, { recursive: true });
  fs.writeFileSync(path.join(extProj, '.gitignore'), 'node_modules/\nPLAN.md\n.omp/\n', 'utf8');
  const san = deployUtils.sanitizePollutedProjectGitignore(extProj);
  assert.strictEqual(san.modified, true);
  assert.strictEqual(fs.readFileSync(path.join(extProj, '.gitignore'), 'utf8'), 'node_modules/\n');
  assert.strictEqual(deployUtils.pruneWorkspacePollution(extProj).skipped, true);
  console.log('  ok   vector_pipeline, mcp/three_asset/blender_refiner, and deploy_utils');
}

async function run() {
  console.log('Running test_core_ts_batch9.js...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-core-ts-b9-'));
  try {
    await testBridgeGeminiAndConfigMerger(tmpRoot);
    testSoulAndGlobalSkillSync(tmpRoot);
    await testVectorPipelineAndBlenderRefinerAndDeployUtils(tmpRoot);
    console.log('PASS test_core_ts_batch9 (all 7 modules & edge cases passed)');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
