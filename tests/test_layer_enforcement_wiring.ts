#!/usr/bin/env node
'use strict';

/**
 * The v3 layer gate only protects the tree while it is enforced. Phase 0 ran
 * warn-only, which is indistinguishable from a pass in CI: a new cross-domain
 * import printed a warning and the job stayed green. These assertions pin the
 * enforced state so a quiet revert to warn-only fails here.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const checks = require(path.join(ROOT, 'scripts', 'check_layers.ts'));

console.log('Running test_layer_enforcement_wiring.js...');

// The package script enforces.
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
assert.match(
  pkg.scripts['check:layers'],
  /check_layers\.js --enforce/,
  'check:layers must run the layer gate with --enforce'
);
console.log('  ✓ package.json check:layers passes --enforce');

// Cross-platform CI enforces, in every job that runs the gate.
const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'cross-platform.yml'), 'utf8');
const gateCalls = workflow.split('\n').filter((line) => /node scripts\/check_layers\.js/.test(line));
assert.ok(gateCalls.length > 0, 'CI must run the layer gate');
for (const call of gateCalls) {
  assert.match(call, /--enforce/, `CI layer gate must be enforced, got: ${call.trim()}`);
}
console.log(`  ✓ CI runs the layer gate with --enforce (${gateCalls.length} call site(s))`);

// The enforced gate actually runs clean on this tree.
const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check_layers.ts'), '--enforce'], {
  cwd: ROOT,
  encoding: 'utf8'
});
assert.strictEqual(run.status, 0, `enforced layer gate must exit 0, got ${run.status}:\n${run.stderr || run.stdout}`);
assert.match(run.stdout, /mode: enforce/, 'the run must report enforce mode');
console.log('  ✓ enforced layer gate exits 0 and reports enforce mode');

// Enforcement semantics: a real forbidden edge is classified as such, so the
//    exit path above is not passing because every edge is allowed.
assert.strictEqual(checks.isAllowed('domain', 'adapters'), false, 'domain -> adapters must stay forbidden');
assert.strictEqual(checks.isAllowed('adapters', 'domain'), true, 'a declared edge must stay allowed');
console.log('  ✓ the rule table still forbids a domain -> adapters edge');

console.log('Layer enforcement wiring: 4 checks passed.');