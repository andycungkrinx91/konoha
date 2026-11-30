#!/usr/bin/env node
'use strict';

/**
 * tests/test_trust_benchmark.ts
 * Regression tests for the Konoha paired trust benchmark harness, committed
 * provider-reported dataset, arithmetic invariants, and docs/BENCHMARK.md sync.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const {
  ACTIVE_DELEGATES,
  parseOpenCodeJsonStream,
  sumTurns,
  extractJsonObject,
  gradeResponse,
  validateTrustBenchmark,
  loadTrustBenchmark
} = require('../scripts/bench_trust.ts');

const ROOT = path.resolve(__dirname, '..');
const BENCHMARK_DOC = path.join(ROOT, 'docs', 'BENCHMARK.md');

console.log('Running test_trust_benchmark.ts...');

// Parser and deterministic grader unit checks
const sampleStream = [
  JSON.stringify({ type: 'tool_use', part: { tool: 'konoha_read_file_range' } }),
  JSON.stringify({
    type: 'step_finish',
    part: { tokens: { input: 1000, output: 40, reasoning: 10, cache: { read: 500, write: 0 }, total: 1550 } }
  }),
  JSON.stringify({ type: 'text', part: { text: '```json\n{"version":"2.2.26"}\n```' } }),
  JSON.stringify({
    type: 'step_finish',
    part: { tokens: { input: 120, output: 15, reasoning: 0, cache: { read: 1400, write: 0 }, total: 1535 } }
  })
].join('\n');

const parsed = parseOpenCodeJsonStream(sampleStream);
assert.strictEqual(parsed.telemetryAvailable, true);
assert.strictEqual(parsed.turns.length, 2);
assert.deepStrictEqual(parsed.toolsCalled, ['konoha_read_file_range']);
const totals = sumTurns(parsed.turns);
assert.strictEqual(totals.input_tokens, 1120);
assert.strictEqual(totals.output_tokens, 55);
assert.strictEqual(totals.cache_read_tokens, 1900);
assert.strictEqual(totals.total_tokens, 3085);

assert.deepStrictEqual(extractJsonObject(parsed.text), { version: '2.2.26' });
assert.strictEqual(gradeResponse(parsed.text, { version: '2.2.26' }).passed, true);
assert.strictEqual(gradeResponse(parsed.text, { version: '0.0.0' }).passed, false);
assert.strictEqual(gradeResponse('not json', { version: '2.2.26' }).passed, false);
console.log('  ✓ Stream parser, turn summation, and deterministic grader verified.');

// Committed trust benchmark artifact validation
const doc = loadTrustBenchmark();
assert.ok(doc, 'docs/benchmarks/trust-benchmark.json must exist and validate');
assert.strictEqual(doc.token_source, 'provider_reported');
assert.strictEqual(doc.byte_inference_used, false);
assert.strictEqual(doc.paired_tasks.length, doc.sample_size.paired_tasks);
assert.strictEqual(doc.delegates.length, ACTIVE_DELEGATES.length);
assert.ok(doc.delegates.every((d: { delegate: string }) => d.delegate !== 'yamanaka'));
assert.ok(Array.isArray(doc.unmeasurable_metrics) && doc.unmeasurable_metrics.length >= 2);
assert.ok(Array.isArray(doc.uncertainty_and_limitations) && doc.uncertainty_and_limitations.length >= 3);
console.log(`  ✓ Committed trust-benchmark.json valid (${doc.paired_tasks.length} paired tasks, ${doc.delegates.length} delegates).`);

// CLI --check contract
const cliRes = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'bench_trust.ts'), '--check'], {
  cwd: ROOT,
  encoding: 'utf8'
});
assert.strictEqual(cliRes.status, 0, `bench_trust --check failed: ${cliRes.stderr || cliRes.stdout}`);
console.log('  ✓ scripts/bench_trust.ts --check exits with code 0.');

// Induced failure checks: byte-inferred or tampered totals must fail validation
const badByteInference = JSON.parse(JSON.stringify(doc));
badByteInference.byte_inference_used = true;
assert.throws(() => validateTrustBenchmark(badByteInference), /byte_inference_used/);

const badTotals = JSON.parse(JSON.stringify(doc));
badTotals.paired_tasks[0].no_konoha.totals.total_tokens += 1;
assert.throws(() => validateTrustBenchmark(badTotals), /!== sum\(turns\)/);

const badPathLeak = JSON.parse(JSON.stringify(doc));
badPathLeak.uncertainty_and_limitations.push('/home/alice/secret');
assert.throws(() => validateTrustBenchmark(badPathLeak), /host home paths/);
console.log('  ✓ Induced failure checks reject byte inference, tampered totals, and host paths.');

// docs/BENCHMARK.md synchronization check
const md = fs.readFileSync(BENCHMARK_DOC, 'utf8');
assert.ok(md.includes('Paired Trust Benchmark'), 'docs/BENCHMARK.md must include Paired Trust Benchmark section');
assert.ok(md.includes('docs/benchmarks/trust-benchmark.json'), 'docs/BENCHMARK.md must reference trust-benchmark.json');
assert.ok(md.includes(String(doc.summary.no_konoha.total_tokens)), 'docs/BENCHMARK.md must render no-Konoha total tokens');
assert.ok(md.includes(String(doc.summary.with_konoha.total_tokens)), 'docs/BENCHMARK.md must render with-Konoha total tokens');
for (const delegate of ACTIVE_DELEGATES) {
  assert.ok(md.includes(`\`${delegate}\``), `docs/BENCHMARK.md must list delegate ${delegate}`);
}
console.log('  ✓ docs/BENCHMARK.md synchronized with trust-benchmark.json.');
console.log('All tests in test_trust_benchmark.ts passed cleanly!');
