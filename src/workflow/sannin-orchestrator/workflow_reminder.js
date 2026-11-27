#!/usr/bin/env node
'use strict';

/** Compiled-output shim for `src/workflow/sannin-orchestrator/workflow_reminder.ts`. */
let compiled;
try {
  compiled = require('../../../dist/workflow/sannin-orchestrator/workflow_reminder');
} catch (err) {
  if (!err || err.code !== 'MODULE_NOT_FOUND') throw err;
  try {
    compiled = require('./dist/workflow/sannin-orchestrator/workflow_reminder');
  } catch (fallbackErr) {
    if (fallbackErr && fallbackErr.code === 'MODULE_NOT_FOUND') {
      throw new Error('Compiled TypeScript output is missing: dist/workflow/sannin-orchestrator/workflow_reminder.js. Run `pnpm build:ts`.');
    }
    throw fallbackErr;
  }
}
module.exports = compiled;
