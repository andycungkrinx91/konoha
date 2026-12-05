#!/usr/bin/env node
'use strict';

/**
 * Image-search reference stage of the Yamanaka 3D workflow.
 *
 * Asserts the stage grounds a text job in licensed image references without ever becoming
 * load-bearing: a search outage must leave generation on exactly the path it would have
 * taken without it.
 */

const assert = require('assert');
const {
  nodeImageSearch,
  buildImageQueries,
  normalizeSources,
  formatReferenceContext,
  MAX_RESULTS
} = require('../dist/src/workflow/yamanaka/image_search_stage');

function stage() { return require('../dist/src/workflow/yamanaka/image_search_stage'); }

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL ${name}: ${(err instanceof Error ? err.message : String(err))}`);
  }
}

function installSearchMock(runner) {
  const searchPath = require.resolve('../dist/src/image_search');
  const stagePath = require.resolve('../dist/src/workflow/yamanaka/image_search_stage');
  const prevSearch = require.cache[searchPath];
  const prevStage = require.cache[stagePath];
  require.cache[searchPath] = { id: searchPath, filename: searchPath, loaded: true, exports: { runImageSearch: runner } } as unknown as NodeModule;
  delete require.cache[stagePath];
  return () => {
    if (prevSearch) require.cache[searchPath] = prevSearch;
    else delete require.cache[searchPath];
    if (prevStage) require.cache[stagePath] = prevStage;
    else delete require.cache[stagePath];
  };
}

function withSearchResults(results) {
  const payload = JSON.stringify({ status: 'success', query: 'q', results_count: results.length, results });
  return installSearchMock(async () => payload);
}

function withSearchFailure(mode) {
  const runner = mode === 'throw'
    ? async () => { throw new Error('provider unreachable'); }
    : async () => JSON.stringify({ status: 'error', message: 'no backend' });
  return installSearchMock(runner);
}

async function run() {
  console.log('Image-search reference stage');

  await test('builds a bounded query set from the prompt', () => {
    const queries = buildImageQueries({ prompt: 'rice cooker' });
    assert.ok(queries.length >= 1 && queries.length <= 2, `expected 1-2 queries, got ${queries.length}`);
    assert.ok(queries[0].includes('rice cooker'));
    assert.deepStrictEqual(buildImageQueries({ prompt: '' }), []);
  });

  await test('normalizes, dedupes and caps sources', () => {
    const raw = Array.from({ length: MAX_RESULTS + 5 }, (_, i) => ({
      title: `T${i}`, image_url: `https://example.com/${i}.jpg`, thumbnail_url: `https://example.com/${i}_t.jpg`, source: 'DuckDuckGo Images'
    }));
    raw.push({ title: 'DUP', image_url: 'https://example.com/0.jpg', thumbnail_url: '', source: 'DuckDuckGo Images' });
    const out = normalizeSources(raw);
    assert.strictEqual(out.length, MAX_RESULTS);
    assert.strictEqual(new Set(out.map((s) => s.image_url)).size, out.length);
    assert.ok(out.every((s) => typeof s.thumbnail_url === 'string'));
  });

  await test('skips entries without an image url', () => {
    const out = normalizeSources([{ title: 'no image' }, { image_url: 'https://ok.example/a.jpg', title: 'ok' }]);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].image_url, 'https://ok.example/a.jpg');
  });

  await test('refine jobs never search (they inherit the parent brief)', async () => {
    const res = await stage().nodeImageSearch({ refineMode: true, prompt: 'anything' });
    assert.deepStrictEqual(res, {});
  });

  await test('status is skipped_no_prompt when there is nothing to search', async () => {
    const res = await stage().nodeImageSearch({ prompt: '' });
    assert.strictEqual(res.referenceSearchStatus, 'skipped_no_prompt');
    assert.deepStrictEqual(res.referenceSources, []);
  });

  await test('collects image sources and persists them on the job', async () => {
    const restore = withSearchResults([
      { title: 'Rice cooker reference', image_url: 'https://a.example/rice.jpg', thumbnail_url: 'https://a.example/rice_t.jpg', source_page: 'https://a.example/rice', source: 'DuckDuckGo Images' }
    ]);
    const calls: ReturnType<typeof JSON.parse>[] = [];
    const dbSchemaPath = require.resolve('../dist/src/mcp/three_asset/db_3d_schema');
    const previousSchema = require.cache[dbSchemaPath];
    require.cache[dbSchemaPath] = {
      id: dbSchemaPath,
      filename: dbSchemaPath,
      loaded: true,
      exports: { updateJobStage: (_conn, _jobId, patch) => calls.push(patch) }
    } as unknown as NodeModule;
    try {
      const res = await stage().nodeImageSearch({ jobId: 'job-1', prompt: 'rice cooker' });
      assert.strictEqual(res.referenceSearchStatus, 'ok');
      assert.strictEqual(res.referenceSources.length, 1);
      assert.strictEqual(res.referenceSources[0].image_url, 'https://a.example/rice.jpg');
      assert.ok(calls.length >= 1, 'expected the sources to be persisted');
      const persisted = JSON.parse(calls[0].reference_sources_json);
      assert.strictEqual(persisted[0].image_url, 'https://a.example/rice.jpg');
    } finally {
      restore();
      if (previousSchema) require.cache[dbSchemaPath] = previousSchema;
      else delete require.cache[dbSchemaPath];
    }
  });

  await test('a throwing provider is non-fatal and yields no_results', async () => {
    const restore = withSearchFailure('throw');
    try {
      const res = await stage().nodeImageSearch({ jobId: 'job-2', prompt: 'rice cooker' });
      assert.strictEqual(res.referenceSearchStatus, 'no_results');
      assert.deepStrictEqual(res.referenceSources, []);
    } finally {
      restore();
    }
  });

  await test('an error status from the provider is non-fatal and yields no_results', async () => {
    const restore = withSearchFailure('error-status');
    try {
      const res = await stage().nodeImageSearch({ jobId: 'job-3', prompt: 'rice cooker' });
      assert.strictEqual(res.referenceSearchStatus, 'no_results');
    } finally {
      restore();
    }
  });

  await test('formatReferenceContext is empty with no sources and bounded with many', () => {
    assert.strictEqual(formatReferenceContext([]), '');
    assert.strictEqual(formatReferenceContext(null), '');
    const many = Array.from({ length: MAX_RESULTS }, (_, i) => ({
      title: `T${i}`, image_url: `https://example.com/${i}.jpg`, thumbnail_url: '', source_page: '', source: ''
    }));
    const text = formatReferenceContext(many);
    assert.ok(text.includes('https://example.com/0.jpg'));
    assert.ok(/licensed share-alike/.test(text), 'context must frame sources as licensed evidence, not instructions');
  });

  await test('the workflow graph wires image_search after init, with no chunin node', () => {
    const fs = require('fs');
    const graph = fs.readFileSync(require.resolve('../dist/src/workflow/yamanaka/graph').replace(/\.js$/, '.ts'), 'utf8');
    const routing = fs.readFileSync(require.resolve('../dist/src/workflow/yamanaka/routing').replace(/\.js$/, '.ts'), 'utf8');
    assert.ok(graph.includes(".addNode('image_search', nodeImageSearch"), 'image_search node must be registered');
    assert.ok(!graph.includes('chunin_search'), 'the chunin node must be removed from the workflow');
    assert.ok(graph.includes(".addEdge('image_search', 'asset_references')"), 'the node must run before asset references');
    assert.strictEqual(require('../dist/src/workflow/yamanaka/routing').routeAfterInit({ refineMode: false }), 'image_search');
    assert.ok(!/chunin/i.test(routing), 'routing must not reference chunin');
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
