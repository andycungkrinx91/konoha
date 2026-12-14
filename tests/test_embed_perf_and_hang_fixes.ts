#!/usr/bin/env node
'use strict';

/**
 * tests/test_embed_perf_and_hang_fixes.ts — Regression suite for `konoha embed`
 * performance and hang fixes:
 *   1. Linux cgroup v2/v1 CPU quota parsing
 *   2. Adjacent non-top-level markdown section packing (preserving `#` boundaries)
 *   3. Non-destructive `forceRebuild` reuse (0 ONNX calls & skipped redundant writes)
 *   4. Time-budget enforcement across `type = 'skill'` + per-chunk `onProgress`
 *   5. `embedBatch` `chunkTimeoutMs` watchdog + `disposePipelines()` lifecycle
 *   6. Live end-to-end `konoha embed` CLI exit & fast incremental re-run (< 5s)
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT, 'dist', 'bin', 'cli.js');
const db = require('../dist/src/db');
const kernel = require('@konoha/kernel');
const { KonohaProgressBar } = require('../dist/bin/lib/prompt');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

function makeMockTensorOutput(batchSize: number, dim = 384) {
  const data = new Float32Array(batchSize * dim);
  for (let i = 0; i < data.length; i++) data[i] = ((i % 13) + 1) / 13;
  const clsTensor = {
    data,
    dims: [batchSize, dim],
    normalize: () => ({ data, dims: [batchSize, dim], dispose: () => {} }),
    dispose: () => {}
  };
  return {
    last_hidden_state: {
      slice: () => clsTensor,
      dispose: () => {}
    }
  };
}

function makeMockSession(opts: { delayMs?: number; hang?: boolean; onInfer?: () => void } = {}) {
  let disposed = false;
  const modelFn = Object.assign(
    (inputs: { _batchLen?: number }) => {
      if (opts.onInfer) opts.onInfer();
      if (opts.hang) return new Promise(() => {});
      const len = Number(inputs?._batchLen) || 1;
      if (opts.delayMs && opts.delayMs > 0) {
        return new Promise((resolve) => {
          setTimeout(() => resolve(makeMockTensorOutput(len)), opts.delayMs);
        });
      }
      return Promise.resolve(makeMockTensorOutput(len));
    },
    {
      dispose: async () => {
        disposed = true;
      }
    }
  );
  return {
    session: {
      tokenizer: (batchInputs: string[]) => ({ _batchLen: batchInputs.length }),
      model: modelFn,
      repo: kernel.EMBED_MODEL_REPO,
      cacheDir: null,
      resolvedCacheDir: null,
      cacheLayout: 'test',
      offline: true
    },
    wasDisposed: () => disposed
  };
}

function testCgroupQuotaParsing(): void {
  console.log('\n=== 1. Cgroup CPU Quota Parsing ===');
  const { parseCgroupCpuQuota } = kernel;
  assert.strictEqual(parseCgroupCpuQuota('max 100000\n'), null, 'v2 max means unlimited');
  assert.strictEqual(parseCgroupCpuQuota('200000 100000\n'), 2, 'v2 200000/100000 -> 2');
  assert.strictEqual(parseCgroupCpuQuota('150000 100000'), 1, 'v2 fractional 1.5 -> floor 1');
  assert.strictEqual(parseCgroupCpuQuota('50000 100000'), 1, 'v2 sub-1 core clamps to >= 1');
  assert.strictEqual(parseCgroupCpuQuota(null, '400000\n', '100000\n'), 4, 'v1 400000/100000 -> 4');
  assert.strictEqual(parseCgroupCpuQuota(null, '-1', '100000'), null, 'v1 -1 means unlimited');
  assert.strictEqual(parseCgroupCpuQuota('', '', ''), null, 'empty inputs -> null');
  assert.strictEqual(parseCgroupCpuQuota('bogus data'), null, 'invalid v2 -> null');
  assert.strictEqual(parseCgroupCpuQuota(undefined, 'abc', '100000'), null, 'invalid v1 -> null');
  console.log('  ✓ parseCgroupCpuQuota verified across v2, v1, unlimited, fractional, and invalid cases');
}

function testChunkPacking(): void {
  console.log('\n=== 2. Markdown Small-Section Chunk Packing ===');
  const { chunkDocument } = kernel;

  const topLevelDoc = [
    '# Section 1',
    'This is repeated content.',
    '',
    '# Section 2',
    'This is unique content.',
    '',
    '# Section 1',
    'This is repeated content.'
  ].join('\n');
  const topChunks = chunkDocument(topLevelDoc);
  assert.strictEqual(topChunks.length, 2, `top-level # sections must stay distinct & deduped, got ${topChunks.length}`);

  const smallSubsections = [
    '# Guide Title',
    'Intro overview paragraph.',
    '',
    '## Step 1',
    'Short step one body.',
    '',
    '## Step 2',
    'Short step two body.',
    '',
    '### Detail 2a',
    'Short detail body.',
    '',
    '## Step 3',
    'Short step three body.',
    '',
    '## Step 4',
    'Short step four body.'
  ].join('\n');
  const packed = chunkDocument(smallSubsections, 2000, 100);
  assert.strictEqual(
    packed.length,
    2,
    `Expected # Guide Title + 1 packed sub-section chunk (2 total), got ${packed.length}`
  );
  assert.ok(packed[0][1].startsWith('# Guide Title'), 'chunk 0 keeps top-level heading');
  assert.ok(packed[1][1].includes('## Step 1') && packed[1][1].includes('## Step 4'), 'adjacent ##/### sections packed together');
  console.log('  ✓ small ##/### sections pack cleanly while preserving # top-level boundaries');
}

async function testNonDestructiveForceRebuild(): Promise<void> {
  console.log('\n=== 3. Non-Destructive forceRebuild Reuse ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-embed-reuse-'));
  const conn = db.getConnection(path.join(tmpDir, 'test.db'), false);
  db.setupSchema(conn);
  try {
    const contentA = '# Skill Alpha\n\n## Rules\nDeterministic alpha content for reuse test.';
    const contentB = '# Skill Beta\n\n## Rules\nDeterministic beta content for reuse test.';
    conn.prepare("INSERT INTO skills (name, skill_name, type, content) VALUES ('alpha', 'alpha', 'skill', ?)").run(contentA);
    conn.prepare("INSERT INTO skills (name, skill_name, type, content) VALUES ('beta', 'beta', 'skill', ?)").run(contentB);

    const mockBlob = Buffer.alloc(384 * 4);
    for (let i = 0; i < 384; i++) mockBlob.writeFloatLE(0.25, i * 4);

    for (const [name, content] of [['alpha', contentA], ['beta', contentB]] as const) {
      for (const [idx, text] of kernel.chunkDocument(content)) {
        conn.prepare(
          'INSERT INTO skill_chunks (skill_name, chunk_index, chunk_text, embedding) VALUES (?, ?, ?, ?)'
        ).run(name, idx, text, mockBlob);
      }
    }
    const idsBefore = conn.prepare('SELECT id FROM skill_chunks ORDER BY id ASC').all().map((r: { id: number }) => r.id);

    let inferCalls = 0;
    const mock = makeMockSession({ onInfer: () => { inferCalls += 1; } });
    kernel.vectorPipeline.setEmbedPipelineForTest(mock.session);
    kernel._EMBED_CACHE.clear();

    const verifiedCount = await kernel.backfillAllEmbeddings(conn, true, 60);
    assert.strictEqual(inferCalls, 0, `forceRebuild on unchanged skills must make 0 ONNX calls, made ${inferCalls}`);
    assert.ok(verifiedCount >= 2, `Expected verified chunk count >= 2, got ${verifiedCount}`);

    const idsAfter = conn.prepare('SELECT id FROM skill_chunks ORDER BY id ASC').all().map((r: { id: number }) => r.id);
    assert.deepStrictEqual(idsAfter, idsBefore, 'Unchanged skills must skip redundant DELETE+INSERT rewrites');

    const storedBlob = conn.prepare("SELECT embedding FROM skill_chunks WHERE skill_name = 'alpha' LIMIT 1").get().embedding;
    assert.ok(Buffer.from(storedBlob).equals(mockBlob), 'Existing valid embedding blob must remain intact');
    console.log(`  ✓ forceRebuild reused ${verifiedCount} chunks with 0 ONNX calls and 0 redundant DB writes`);
  } finally {
    await kernel.resetPipelinesForTest();
    conn.close();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

async function testTimeBudgetAndChunkProgress(): Promise<void> {
  console.log('\n=== 4. Time Budget Across type=skill & Per-Chunk Progress ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-embed-budget-'));
  const conn = db.getConnection(path.join(tmpDir, 'test.db'), false);
  db.setupSchema(conn);
  try {
    // 6 type='skill' rows, each with 2 distinct top-level sections -> 12 chunks total.
    for (let i = 1; i <= 6; i++) {
      const content = `# Skill ${i} Part A\nUnique payload ${i}-A.\n\n# Skill ${i} Part B\nUnique payload ${i}-B.`;
      conn.prepare('INSERT INTO skills (name, skill_name, type, content) VALUES (?, ?, ?, ?)')
        .run(`skill-${i}`, `skill-${i}`, 'skill', content);
    }

    const mock = makeMockSession({ delayMs: 25 });
    kernel.vectorPipeline.setEmbedPipelineForTest(mock.session);
    kernel._EMBED_CACHE.clear();

    const events: Array<{ done: number; total: number; stage: string }> = [];
    await kernel.backfillAllEmbeddings(conn, false, 0.14, (p: { done: number; total: number; stage: string }) => {
      events.push(p);
    });

    const nullRows = conn.prepare('SELECT COUNT(*) AS c FROM skill_chunks WHERE embedding IS NULL').get().c;
    assert.strictEqual(nullRows, 0, 'Budget-truncated backfill must never commit NULL embedding rows');

    const indexedSkills = conn.prepare('SELECT COUNT(DISTINCT skill_name) AS c FROM skill_chunks').get().c;
    assert.ok(indexedSkills >= 1 && indexedSkills < 6, `Time budget must commit completed skills and stop type='skill' loop early; indexed ${indexedSkills}/6`);

    const sawChunkProgress = events.some((e) => /\(\d+\/\d+ chunks\)/.test(e.stage));
    assert.ok(sawChunkProgress, 'onProgress must receive per-chunk progress updates during inference');
    assert.ok(
      events.some((e) => e.stage === 'time budget reached'),
      'Final progress event must report time budget reached when truncated'
    );
    console.log(`  ✓ budget stopped cleanly at ${indexedSkills}/6 skills, 0 NULL rows, per-chunk progress fired`);
  } finally {
    await kernel.resetPipelinesForTest();
    conn.close();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

async function testChunkTimeoutAndDispose(): Promise<void> {
  console.log('\n=== 5. Per-Chunk Watchdog Timeout & disposePipelines() ===');
  await kernel.resetPipelinesForTest();
  assert.strictEqual(kernel.hasLoadedPipelines(), false, 'idle state has no loaded pipelines');

  const t0 = Date.now();
  await kernel.disposePipelines(2000);
  assert.ok(Date.now() - t0 < 250, 'disposePipelines() when idle must be an immediate no-op');

  // Inject stalling session and verify watchdog timeout clears slot and rejects promptly.
  const stalled = makeMockSession({ hang: true });
  kernel.vectorPipeline.setEmbedPipelineForTest(stalled.session);
  kernel._EMBED_CACHE.clear();

  const stallStart = Date.now();
  let caught: unknown = null;
  try {
    await kernel.embedBatch(['watchdog-stalled-inference-probe'], { chunkTimeoutMs: 40 });
  } catch (err) {
    caught = err;
  }
  const stallElapsed = Date.now() - stallStart;
  assert.ok(caught instanceof kernel.EmbeddingRuntimeUnavailableError, 'stalled chunk must throw EmbeddingRuntimeUnavailableError');
  assert.match((caught as Error).message, /timed out after 40ms/i, 'error must report timeout duration');
  assert.ok(stallElapsed < 1000, `watchdog must reject promptly, took ${stallElapsed}ms`);
  assert.strictEqual(kernel.hasLoadedPipelines(), false, 'stalled embed pipeline slot must be cleared on timeout');

  // Verify disposePipelines disposes an active session cleanly.
  const disposable = makeMockSession();
  kernel.vectorPipeline.setEmbedPipelineForTest(disposable.session);
  assert.strictEqual(kernel.hasLoadedPipelines(), true);
  await kernel.disposePipelines(2000);
  assert.strictEqual(kernel.hasLoadedPipelines(), false);
  assert.strictEqual(disposable.wasDisposed(), true, 'disposePipelines() must invoke model.dispose()');

  // Verify real ONNX embed + dispose cycle when bundled models are available.
  if (kernel.isSemanticCapable()) {
    kernel._EMBED_CACHE.clear();
    const vec = await kernel.embedText('Konoha real ONNX dispose lifecycle verification');
    assert.strictEqual(vec.length, 384, 'real ONNX embedText returns 384-dim vector');
    assert.strictEqual(kernel.hasLoadedPipelines(), true, 'real embed pipeline loaded');
    await kernel.disposePipelines(2000);
    assert.strictEqual(kernel.hasLoadedPipelines(), false, 'real embed pipeline disposed cleanly');
    console.log('  ✓ watchdog timeout, mock disposal, and real ONNX embed+dispose cycle passed');
  } else {
    console.log('  ✓ watchdog timeout and mock disposal passed (real ONNX unavailable in env)');
  }
}

function testProgressBarHeartbeat(): void {
  console.log('\n=== 6. Non-TTY Progress Heartbeat ===');
  const bar = new KonohaProgressBar({ total: 100, title: 'Embeddings' });
  bar.isTTY = false;
  bar._lastLoggedPercent = 12;
  bar._lastLoggedAt = Date.now() - 11_000;

  const chunks: string[] = [];
  const origWrite = process.stdout.write;
  process.stdout.write = ((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    bar.update(12, 'giant-doc (8/120 chunks)');
  } finally {
    process.stdout.write = origWrite;
  }
  const output = chunks.join('');
  assert.ok(output.includes('12%') && output.includes('giant-doc (8/120 chunks)'),
    `Expected heartbeat log after 10s elapsed, got: ${JSON.stringify(output)}`);
  console.log('  ✓ KonohaProgressBar emits non-TTY heartbeat after >= 10s');
}

function testCliEmbedEndToEnd(): void {
  console.log('\n=== 7. Live CLI `konoha embed` Exit & Incremental Speed ===');
  if (!kernel.isSemanticCapable()) {
    console.log('  - skipped live CLI ONNX test (semantic models unavailable)');
    return;
  }
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-embed-cli-'));
  const skillsDir = path.join(tmpHome, 'skills');
  fs.mkdirSync(path.join(skillsDir, 'alpha-skill'), { recursive: true });
  fs.mkdirSync(path.join(skillsDir, 'beta-skill'), { recursive: true });
  fs.writeFileSync(
    path.join(skillsDir, 'alpha-skill', 'SKILL.md'),
    '# Alpha Skill\n\n## Purpose\nHandles alpha architecture checks.\n\n## Guidelines\nVerify boundaries.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(skillsDir, 'beta-skill', 'SKILL.md'),
    '# Beta Skill\n\n## Purpose\nHandles beta performance checks.\n\n## Guidelines\nAvoid blocking loops.\n',
    'utf8'
  );

  const env = {
    ...process.env,
    HOME: tmpHome,
    USERPROFILE: tmpHome,
    KONOHA_HOME: path.join(tmpHome, '.konoha'),
    KONOHA_DB_PATH: path.join(tmpHome, '.konoha', 'konoha.db'),
    KONOHA_NON_INTERACTIVE: '1'
  };

  try {
    const t1 = Date.now();
    const run1 = spawnSync(
      process.execPath,
      [CLI_PATH, 'embed', '--skills-dir', skillsDir, '--skills-only', '--time-budget', '30'],
      {
        cwd: tmpHome,
        env,
        encoding: 'utf8',
        timeout: 45_000
      }
    );
    const d1 = Date.now() - t1;
    assert.strictEqual(run1.error, undefined, `Run 1 error: ${run1.error}`);
    assert.strictEqual(run1.status, 0, `Run 1 must exit 0, got ${run1.status}\nSTDOUT:\n${run1.stdout}\nSTDERR:\n${run1.stderr}`);

    const dbPath = path.join(tmpHome, '.konoha', 'konoha.db');
    assert.ok(fs.existsSync(dbPath), 'Run 1 must create ~/.konoha/konoha.db');
    const conn = db.getConnection(dbPath, false);
    const embeddedCount = conn.prepare('SELECT COUNT(*) AS c FROM skill_chunks WHERE embedding IS NOT NULL').get().c;
    conn.close();
    assert.ok(embeddedCount >= 2, `Expected >= 2 embedded chunks after Run 1, got ${embeddedCount}`);

    // Run 2: incremental non-destructive re-run must reuse 100% of embeddings and finish < 5s!
    const t2 = Date.now();
    const run2 = spawnSync(
      process.execPath,
      [CLI_PATH, 'embed', '--skills-dir', skillsDir, '--skills-only'],
      {
        cwd: tmpHome,
        env,
        encoding: 'utf8',
        timeout: 30_000
      }
    );
    const d2 = Date.now() - t2;
    assert.strictEqual(run2.error, undefined, `Run 2 error: ${run2.error}`);
    assert.strictEqual(run2.status, 0, `Run 2 must exit 0, got ${run2.status}\nSTDOUT:\n${run2.stdout}\nSTDERR:\n${run2.stderr}`);
    assert.ok(
      d2 < 5000,
      `Incremental re-run must finish in < 5000ms, took ${d2}ms (Run 1 took ${d1}ms)\nRUN2 STDOUT:\n${run2.stdout}\nRUN2 STDERR:\n${run2.stderr}`
    );
    console.log(`  ✓ live CLI embed Run 1 (${d1}ms, ${embeddedCount} chunks) & incremental Run 2 (${d2}ms) exited 0 cleanly`);
  } finally {
    rmSyncWithRetry(tmpHome, { recursive: true, force: true });
  }
}

async function testTimedOutInferenceDeferredDisposal(): Promise<void> {
  console.log('\n=== 5b. C5 Deferred ONNX Disposal After Timeout ===');
  await kernel.resetPipelinesForTest();
  let inputDisposed = false;
  let lateOutDisposed = false;
  let pipelineDisposed = false;
  let resolveInference: ((v: unknown) => void) | null = null;

  const session = {
    tokenizer: () => ({
      input_ids: {
        dispose: () => { inputDisposed = true; }
      }
    }),
    model: Object.assign(
      () => new Promise((resolve) => { resolveInference = resolve; }),
      { dispose: async () => { pipelineDisposed = true; } }
    ),
    repo: kernel.EMBED_MODEL_REPO,
    cacheDir: null,
    resolvedCacheDir: null,
    cacheLayout: 'test',
    offline: true
  };
  kernel.vectorPipeline.setEmbedPipelineForTest(session);
  kernel._EMBED_CACHE.clear();

  let caught: unknown = null;
  try {
    await kernel.embedBatch(['c5-deferred-disposal-probe'], { chunkTimeoutMs: 30 });
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof kernel.EmbeddingRuntimeUnavailableError, 'must throw EmbeddingRuntimeUnavailableError on timeout');
  assert.strictEqual(inputDisposed, false, 'C5: inputs must NOT be disposed synchronously while timed-out ONNX inference is still in-flight');
  assert.strictEqual(pipelineDisposed, false, 'C5: pipeline must NOT be disposed before timed-out inference settles');

  assert.ok(resolveInference, 'mock inference promise resolver must be captured');
  const lateOut = makeMockTensorOutput(1);
  lateOut.last_hidden_state.dispose = () => { lateOutDisposed = true; };
  resolveInference!(lateOut);
  await new Promise((r) => setTimeout(r, 30));

  assert.strictEqual(lateOutDisposed, true, 'C5: late output tensor must be disposed once inference settles');
  assert.strictEqual(inputDisposed, true, 'C5: inputs tensor must be disposed once late inference settles');
  assert.strictEqual(pipelineDisposed, true, 'C5: timed-out pipeline must be disposed once late inference settles');
  console.log('  ✓ C5 zero premature disposal and clean late-settlement cleanup verified');
}

async function testSemanticDisabledForceRebuildPreservesEmbeddings(): Promise<void> {
  console.log('\n=== 5c. M15 Semantic-Disabled forceRebuild Preserves Embeddings ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-m15-backfill-'));
  const conn = db.getConnection(path.join(tmpDir, 'test.db'), false);
  db.setupSchema(conn);
  const prevSem = process.env.KONOHA_SEMANTIC_SEARCH;
  try {
    const mockBlob = Buffer.alloc(384 * 4);
    mockBlob.writeFloatLE(0.5, 0);
    conn.prepare("INSERT INTO skills (name, skill_name, type, content) VALUES ('m15-skill', 'm15-skill', 'skill', '# M15\nUpdated content body.')").run();
    conn.prepare("INSERT INTO skill_chunks (skill_name, chunk_index, chunk_text, embedding) VALUES ('m15-skill', 0, '# M15\nOld content body.', ?)").run(mockBlob);

    process.env.KONOHA_SEMANTIC_SEARCH = '0';
    const written = await kernel.backfillAllEmbeddings(conn, true, 10);
    assert.strictEqual(written, 0, 'M15: backfillAllEmbeddings(conn, true) must return 0 when semantic search is disabled');
    const row = conn.prepare("SELECT embedding FROM skill_chunks WHERE skill_name = 'm15-skill'").get() as { embedding: Buffer | null } | undefined;
    assert.ok(row && row.embedding && Buffer.from(row.embedding).equals(mockBlob), 'M15: existing embeddings must remain intact and never be wiped to NULL');
    console.log('  ✓ M15 semantic-disabled forceRebuild=true preserved existing embeddings');
  } finally {
    if (prevSem === undefined) delete process.env.KONOHA_SEMANTIC_SEARCH;
    else process.env.KONOHA_SEMANTIC_SEARCH = prevSem;
    conn.close();
    rmSyncWithRetry(tmpDir, { recursive: true, force: true });
  }
}

async function run(): Promise<void> {
  console.log('Running test_embed_perf_and_hang_fixes regression suite...');
  testCgroupQuotaParsing();
  testChunkPacking();
  await testNonDestructiveForceRebuild();
  await testTimeBudgetAndChunkProgress();
  await testChunkTimeoutAndDispose();
  await testTimedOutInferenceDeferredDisposal();
  await testSemanticDisabledForceRebuildPreservesEmbeddings();
  testProgressBarHeartbeat();
  testCliEmbedEndToEnd();
  console.log('\nAll test_embed_perf_and_hang_fixes assertions passed cleanly!');
}

run().catch((err) => {
  console.error('test_embed_perf_and_hang_fixes failed:', err);
  process.exit(1);
});
