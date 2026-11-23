'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/workflow/qa-automation/qa_codify.ts` and compiles to
 * `dist/workflow/qa-automation/qa_codify.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/qa-automation/qa_codify');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/workflow/qa-automation/qa_codify.js. ' +
        'Run `pnpm build:ts`.'
    );
  }
  throw err;
}

module.exports = compiled;
