'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/workflow/akatsuki/review_gate.ts` and compiles to
 * `dist/workflow/akatsuki/review_gate.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/akatsuki/review_gate');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/workflow/akatsuki/review_gate.js. ' +
        'Run `pnpm build:ts`.'
    );
  }
  throw err;
}

module.exports = compiled;
