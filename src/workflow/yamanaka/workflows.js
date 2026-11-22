'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/yamanaka/workflows.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/yamanaka/workflows');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/yamanaka/workflows.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
