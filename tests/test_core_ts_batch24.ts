#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * Contract verification for Core TypeScript Migration Batch 24 modules:
 * codex_manager (+ codex_manager_helpers), opencode_manager, omp_manager,
 * mcp_clients_manager, mcp_clients/claude_code, antigravity_manager.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function run() {
  console.log('Running test_core_ts_batch24...');

  const pairs = [
    ['src/codex_manager', 'dist/codex_manager', 16],
    ['src/codex_manager_helpers', 'dist/codex_manager_helpers', null],
    ['src/opencode_manager', 'dist/opencode_manager', 9],
    ['src/omp_manager', 'dist/omp_manager', 21],
    ['src/mcp_clients_manager', 'dist/mcp_clients_manager', 37],
    ['src/mcp_clients/claude_code', 'dist/mcp_clients/claude_code', 18],
    ['src/antigravity_manager', 'dist/antigravity_manager', 16]
  ];

  for (const [srcRel, distRel, expectedKeyCount] of pairs) {
    assert.ok(fs.existsSync(path.join(ROOT, `${srcRel}.ts`)), `missing ${srcRel}.ts`);
    assert.ok(fs.existsSync(path.join(ROOT, `${srcRel}.js`)), `missing ${srcRel}.js shim`);
    const shimSource = fs.readFileSync(path.join(ROOT, `${srcRel}.js`), 'utf8');
    assert.ok(shimSource.includes('Compiled-output shim'), `${srcRel}.js must be a compiled-output shim`);
    const distMod = require(path.join(ROOT, distRel));
    const shimMod = require(path.join(ROOT, srcRel));
    const shimKeys = Object.keys(shimMod).sort();
    const distKeys = Object.keys(distMod).sort();
    assert.deepStrictEqual(shimKeys, distKeys, `export parity mismatch for ${srcRel}`);
    if (expectedKeyCount !== null) {
      assert.strictEqual(distKeys.length, expectedKeyCount, `${srcRel} export key count drifted`);
    }
  }

  // The claude-code client must keep its permission surface: spawning stays
  // router-only and the canonical roster comes from the canonical source.
  const claudeCode = require(path.join(ROOT, 'src/mcp_clients/claude_code'));
  const src = fs.readFileSync(path.join(ROOT, 'src/mcp_clients/claude_code.ts'), 'utf8');
  assert.ok(src.includes('canonical_agents') || src.includes('getCanonicalAgentNames'),
    'claude_code must derive the roster from the canonical source');

  console.log('test_core_ts_batch24 passed.');
}

try {
  run();
} catch (err) {
  const e = err as { stack?: string };
  console.error(e && e.stack ? e.stack : err);
  process.exit(1);
}
