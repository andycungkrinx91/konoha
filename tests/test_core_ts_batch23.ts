#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * Contract verification for Core TypeScript Migration Batch 23 modules:
 * workflow_runner, workflow_completion, workflow_gates,
 * workflow_sannin_dispatch, workflow, kage-reviewer/sdlc_manager and
 * memory_reporting facade.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function run() {
  console.log('Running test_core_ts_batch23...');

  const specs: Array<[string, number | null]> = [
    ['mcp/workflow_runner', 13],
    ['mcp/workflow_completion', 4],
    ['mcp/workflow_gates', 16],
    ['mcp/workflow_sannin_dispatch', 5],
    ['mcp/workflow', 44],
    ['workflow/kage-reviewer/sdlc_manager', 28],
    ['mcp/memory_reporting', 14]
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

  console.log('test_core_ts_batch23 passed.');
}

try {
  run();
} catch (err) {
  const e = err as { stack?: string };
  console.error(e && e.stack ? e.stack : err);
  process.exit(1);
}
