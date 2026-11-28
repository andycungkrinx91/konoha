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

  const pairs = [
    ['src/mcp/workflow_runner', 'dist/mcp/workflow_runner', 13],
    ['src/mcp/workflow_completion', 'dist/mcp/workflow_completion', 4],
    ['src/mcp/workflow_gates', 'dist/mcp/workflow_gates', 16],
    ['src/mcp/workflow_sannin_dispatch', 'dist/mcp/workflow_sannin_dispatch', 5],
    ['src/mcp/workflow', 'dist/mcp/workflow', 44],
    ['src/workflow/kage-reviewer/sdlc_manager', 'dist/workflow/kage-reviewer/sdlc_manager', 28],
    ['src/mcp/memory_reporting', 'dist/mcp/memory_reporting', 14]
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

  console.log('test_core_ts_batch23 passed.');
}

try {
  run();
} catch (err) {
  const e = err as { stack?: string };
  console.error(e && e.stack ? e.stack : err);
  process.exit(1);
}
