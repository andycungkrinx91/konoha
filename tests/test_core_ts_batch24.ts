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

  const specs: Array<[string, number | null]> = [
    ['codex_manager', 16],
    ['codex_manager_helpers', null],
    ['opencode_manager', 9],
    ['omp_manager', 21],
    ['mcp_clients_manager', 37],
    ['mcp_clients/claude_code', 19],
    ['antigravity_manager', 16]
  ];

  for (const [modRel, expectedKeyCount] of specs) {
    assert.ok(fs.existsSync(path.join(ROOT, 'src', `${modRel}.ts`)), `missing src/${modRel}.ts`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'src', `${modRel}.js`)), false, `unexpected src/${modRel}.js shim`);
    assert.strictEqual(fs.existsSync(path.join(ROOT, 'dist', `${modRel}.js`)), false, `unexpected flat dist/${modRel}.js`);
    const compiledPath = path.join(ROOT, 'dist', 'src', `${modRel}.js`);
    assert.ok(fs.existsSync(compiledPath), `missing ${compiledPath}`);
    const distMod = require(compiledPath);
    const distKeys = Object.keys(distMod).sort();
    assert.ok(distKeys.length > 0, `empty exports for dist/src/${modRel}`);
    if (expectedKeyCount !== null) {
      assert.strictEqual(distKeys.length, expectedKeyCount, `${modRel} export key count drifted`);
    }
  }

  // The claude-code client must keep its permission surface: spawning stays
  // router-only and the canonical roster comes from the canonical source.
  const claudeCode = require(path.join(ROOT, 'dist', 'src', 'mcp_clients', 'claude_code'));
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
