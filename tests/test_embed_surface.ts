'use strict';

/**
 * Merged Cluster 7 suite: ONNX embed batch planning, embed failure diagnostics,
 * and CPU/SMT thread allocation rules.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const {
  planEmbedBatches,
  EMBED_CHARS_PER_TOKEN,
  classifyEmbedFailure,
  formatEmbedFailure,
  RULES,
  threadCountFor,
  THREAD_CEILING
} = require('@konoha/kernel');

function testEmbedBatching(): void {
  console.log('\n=== 1. Embed Batch Planning ===');
  const maxLength = 512;
  const miss = (chars: number) => ({ norm: 'x'.repeat(chars) });
  const tokens = (m: { norm: string }) =>
    Math.min(Math.max(Math.ceil(m.norm.length / EMBED_CHARS_PER_TOKEN), 1), maxLength);

  const short = Array.from({ length: 512 }, () => miss(400));
  const shortBatches = planEmbedBatches(short, 64, maxLength);
  assert.ok(shortBatches.length <= 512 / 16,
    `short chunks must batch at least 16 deep: got ${shortBatches.length} batches for 512`);
  assert.ok(shortBatches.every((b: unknown[]) => b.length <= 64), 'item cap must hold');

  const long = Array.from({ length: 64 }, () => miss(maxLength * EMBED_CHARS_PER_TOKEN));
  const longBatches = planEmbedBatches(long, 64, maxLength);
  assert.ok(longBatches.every((b: unknown[]) => b.length <= 64), 'item cap must hold at the token ceiling');
  assert.strictEqual(longBatches.flat().length, 64, 'every ceiling-width chunk must be placed');

  const mixed = [200, 800, 2000, 500, 1400, 300, 1800, 900]
    .map(miss)
    .sort((a, b) => a.norm.length - b.norm.length);
  const mixedBatches = planEmbedBatches(mixed, 64, maxLength);
  assert.strictEqual(mixedBatches.flat().length, mixed.length, 'every input must appear exactly once');
  let worstWaste = 1;
  for (const b of mixedBatches) {
    const padded = Math.max(...b.map(tokens));
    for (const m of b) worstWaste = Math.max(worstWaste, padded / tokens(m));
  }
  assert.ok(worstWaste <= 2, `padding waste ${worstWaste.toFixed(2)}x must stay within the 2x class bound`);

  assert.deepStrictEqual(planEmbedBatches([], 64, maxLength), [], 'no misses -> no batches');
  const oversize = planEmbedBatches([miss(maxLength * EMBED_CHARS_PER_TOKEN * 4)], 64, maxLength);
  assert.strictEqual(oversize.length, 1, 'an over-length chunk must still be batched');
  assert.strictEqual(planEmbedBatches([miss(0)], 64, maxLength)[0].length, 1, 'empty text still batches');

  const src = fs.readFileSync(path.resolve(__dirname, '..', 'packages', 'kernel', 'src', 'vector_pipeline.ts'), 'utf8');
  const m = src.match(/DEFAULT_EMBED_BATCH_SIZE\s*=\s*(\d+)/);
  assert.ok(m && Number(m[1]) === 1, `embed batch depth must stay 1, found ${m ? m[1] : 'missing'}`);
  const r = src.match(/DEFAULT_RERANK_BATCH_SIZE\s*=\s*(\d+)/);
  assert.ok(r && Number(r[1]) > 1, 'rerank keeps its own deeper batch');
  console.log(`  ✓ ${shortBatches.length} short batches, waste ${worstWaste.toFixed(2)}x, depth ${m[1]}/${r[1]} verified`);
}

function testEmbedDiagnostics(): void {
  console.log('\n=== 2. Embed Failure Diagnostics ===');
  const cases: Array<[string, string]> = [
    ['semantic_disabled', 'Semantic embedding requested while KONOHA_SEMANTIC_SEARCH is disabled.'],
    ['model_download', "Failed to load embed model 'onnx-community/granite': fetch failed"],
    ['dimension_mismatch', 'Embedding dimension mismatch: expected 384, got 768'],
    ['onnx_output', 'Unexpected ONNX output tensor from the Granite embedder'],
    ['runtime_missing', "Cannot find module 'onnxruntime-node'"],
    ['unknown', 'kaboom']
  ];

  for (const [id, message] of cases) {
    const failure = classifyEmbedFailure(new Error(message));
    assert.strictEqual(failure.id, id, `"${message}" must classify as ${id}`);
    assert.ok(failure.summary, `${id} needs a summary`);
    assert.ok(failure.causes.length > 0, `${id} needs at least one cause`);
    assert.ok(failure.fixes.some((f: string) => f.includes('konoha doctor --fix')),
      `${id} must offer konoha doctor --fix`);

    const lines = formatEmbedFailure(failure);
    assert.ok(lines.some((l: string) => l.startsWith('Reason:')), `${id} must print a Reason line`);
    assert.ok(lines.some((l: string) => l.startsWith('How to resolve:')), `${id} must print remedies`);
    assert.ok(lines.some((l: string) => l.includes(message)), `${id} must echo the underlying message`);
  }

  for (const weird of [null, undefined, 'plain string', { message: 'obj' }, 42]) {
    const failure = classifyEmbedFailure(weird);
    assert.ok(failure.id && failure.fixes.length > 0, 'classifier must always return id and fixes');
  }

  const ids = RULES.map((r: { id: string }) => r.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'rule ids must be unique');
  console.log('  ✓ embed diagnostics classification, formatting, and unique rule IDs passed');
}

function testEmbedThreads(): void {
  console.log('\n=== 3. Embed Thread Allocation ===');
  assert.strictEqual(threadCountFor(16, { siblings: 16, cores: 8 }), 8);
  assert.strictEqual(threadCountFor(8, { siblings: 8, cores: 4 }), 4);
  assert.strictEqual(threadCountFor(32, { siblings: 32, cores: 16 }), 16);

  assert.strictEqual(threadCountFor(4, { siblings: 4, cores: 4 }), 4);
  assert.strictEqual(threadCountFor(2, { siblings: 2, cores: 2 }), 2);

  assert.strictEqual(threadCountFor(16, null), THREAD_CEILING);
  assert.strictEqual(threadCountFor(4, null), 4);
  assert.strictEqual(threadCountFor(64, null), THREAD_CEILING);

  assert.strictEqual(threadCountFor(0, null), 1);
  assert.strictEqual(threadCountFor(1, { siblings: 1, cores: 1 }), 1);
  assert.strictEqual(threadCountFor(NaN, null), 1);

  for (const logical of [1, 2, 4, 8, 16, 32, 64, 128]) {
    for (const topology of [null, { siblings: logical, cores: logical }, { siblings: logical, cores: logical / 2 }]) {
      const n = threadCountFor(logical, topology);
      assert.ok(n >= 1 && n <= logical, `threads ${n} must fit in ${logical} logical CPUs`);
    }
  }
  console.log('  ✓ embed thread rules verified across SMT, non-SMT, and unknown topologies');
}

function run(): void {
  console.log('Running test_embed_surface merged suite...');
  testEmbedBatching();
  testEmbedDiagnostics();
  testEmbedThreads();
  console.log('\nAll test_embed_surface assertions passed cleanly!');
}

run();
