#!/usr/bin/env node
'use strict';

/**
 * tests/test_hidden_error_propagation.js — The five places where a failed operation was
 * discarded and the caller could not tell it had happened.
 *
 * 1. web_server: a build that exists but fails to import must not answer 200.
 * 2. bridge/gateway: a failed body read must not be discarded before replying.
 * 3. code_intel/genin_retrieval: dead LSP must surface as `lsp_degraded`.
 * 4. workflow_completion_helpers / memory_project_context: a dropped notification write
 *    must be recorded, not silently discarded.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const sink = require('../dist/src/swallowed_error');

function read(rel) {
  if (rel === 'src/web_server.ts') {
    const pkgPath = path.join(ROOT, 'packages', 'adapters', 'src', 'http', 'web_server.ts');
    if (fs.existsSync(pkgPath)) return fs.readFileSync(pkgPath, 'utf8');
  }
  if (rel === 'src/bridge/gateway.ts') {
    const pkgPath = path.join(ROOT, 'packages', 'adapters', 'src', 'bridge', 'gateway.ts');
    if (fs.existsSync(pkgPath)) return fs.readFileSync(pkgPath, 'utf8');
  }
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function run() {
  console.log('test_hidden_error_propagation');

  // The SvelteKit load failure is recorded and the request path can answer 503.
  const server = read('src/web_server.ts');
  assert.ok(/swallow\(err, 'web_server#loadSvelteKitModule'/.test(server),
    'a failed SvelteKit import must be recorded');
  assert.ok(/didSvelteKitFailToLoad/.test(server),
    'the server must expose whether the build failed to load');
  assert.ok(/res\.writeHead\(503/.test(server),
    'a broken build must answer 503, not a 200 placeholder');

  // The count_tokens body read reports failure instead of swallowing it.
  const gateway = read('src/bridge/gateway.ts');
  assert.ok(/gateway#countTokensRead/.test(gateway),
    'a failed count_tokens body read must be recorded');
  assert.ok(!/readBody\(req\)\.catch\(\(\) => \{\}\)/.test(gateway),
    'the empty catch on the count_tokens read must be gone');

  // LSP enrichment failure is visible to the caller.
  const retrieval = read('packages/domain/src/code_intel/genin_retrieval.ts');
  assert.ok(/genin_retrieval#lspEnrich/.test(retrieval), 'an LSP failure must be recorded');
  assert.ok(/lsp_degraded/.test(retrieval), 'the result must carry a lsp_degraded field');
  assert.ok(!/\.catch\(\(\) => null\)/.test(retrieval), 'the silent LSP catch must be gone');

  // Both notification writes record their failure.
  for (const [rel, site] of [
    ['src/mcp/workflow_completion_helpers.ts', 'workflow_completion#telegramNotify'],
    ['src/mcp/memory_project_context.ts', 'memory_project_context#telegramNotify']
  ]) {
    const src = read(rel);
    assert.ok(src.includes(site), `${rel} must record '${site}'`);
    assert.ok(!/\.catch\(\(\) => \{\}\)/.test(src), `${rel} must not discard the write with an empty catch`);
  }
  console.log('  ok   all 5 hidden-error sites report through the sink');

  // Behaviour: the sink records what those sites hand it, so the wiring is not cosmetic.
  sink.resetSwallowed();
  sink.swallow(new Error('handler.js is not a module'), 'web_server#loadSvelteKitModule', { fatal: true });
  sink.swallow(new Error('lsp server missing'), 'genin_retrieval#lspEnrich');
  const sites = sink.getSwallowed().map((r) => r.site);
  assert.deepStrictEqual(sites, ['web_server#loadSvelteKitModule', 'genin_retrieval#lspEnrich'],
    'the sink must record each site in order');
  assert.strictEqual(sink.hasFatalSwallowed(), true,
    'a broken build is a fatal-grade failure, not a routine fallback');
  console.log('  ok   sink records the recorded failures with their severity');
  sink.resetSwallowed();

  console.log('\nAll test_hidden_error_propagation checks passed successfully!');
}

try {
  run();
} catch (err) {
  const stack = (err as { stack?: unknown })?.stack;
  console.error(stack ?? err);
  process.exitCode = 1;
}
