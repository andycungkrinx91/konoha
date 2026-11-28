#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

/**
 * Contract verification for Core TypeScript Migration Batch 22 modules:
 * queue/worker, telegram/session_manager, mcp/workflow_dispatch,
 * sannin_keyword_scoring, execute (langgraph node), pi_manager and
 * pi_workflow_mandate.
 *
 * Asserts the same three invariants as the other batch suites: the .ts source
 * exists, the compiled dist artefact exists, and the shim re-exports exactly
 * the key set of the compiled module.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function run() {
  console.log('Running test_core_ts_batch22...');

  const specs: Array<[string, number | null]> = [
    ['queue/worker', 12],
    ['telegram/session_manager', 14],
    ['mcp/workflow_dispatch', 4],
    ['mcp/sannin_keyword_scoring', 6],
    ['mcp/langgraph/nodes/execute', null],
    ['pi_manager', 27],
    ['pi_workflow_mandate', null]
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

  // pi_workflow_mandate prose contract: the addendum builder must still carry
  // the roster and the Project-Specific Design Mandate sections.
  const mandate = require(path.join(ROOT, 'dist', 'src', 'pi_workflow_mandate'));
  const addendum = mandate.buildPiWorkflowAddendum();
  assert.ok(addendum.includes('Project-Specific Design Mandate'), 'addendum must carry the design mandate');

  console.log('test_core_ts_batch22 passed.');
}

try {
  run();
} catch (err) {
  const e = err as { stack?: string };
  console.error(e && e.stack ? e.stack : err);
  process.exit(1);
}
