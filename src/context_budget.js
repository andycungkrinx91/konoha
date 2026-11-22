'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/context_budget.ts`.
 */
let compiled;
try {
  compiled = require('../dist/context_budget');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/context_budget.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
