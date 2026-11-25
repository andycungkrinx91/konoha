'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/qa-automation/qa_retention.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/qa-automation/qa_retention');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/qa-automation/qa_retention.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
