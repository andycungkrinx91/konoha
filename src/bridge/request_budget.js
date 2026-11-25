'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/request_budget.ts` and
 * compiles to `dist/bridge/request_budget.js`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/request_budget');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/request_budget.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
