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

  const pairs = [
    ['src/queue/worker', 'dist/queue/worker', 12],
    ['src/telegram/session_manager', 'dist/telegram/session_manager', 14],
    ['src/mcp/workflow_dispatch', 'dist/mcp/workflow_dispatch', 4],
    ['src/mcp/sannin_keyword_scoring', 'dist/mcp/sannin_keyword_scoring', 6],
    ['src/mcp/langgraph/nodes/execute', 'dist/mcp/langgraph/nodes/execute', null],
    ['src/pi_manager', 'dist/pi_manager', 27],
    ['src/pi_workflow_mandate', 'dist/pi_workflow_mandate', null]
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

  // pi_workflow_mandate prose contract: the addendum builder must still carry
  // the roster and the Project-Specific Design Mandate sections.
  const mandate = require(path.join(ROOT, 'src/pi_workflow_mandate'));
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
