'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/code_intel/related.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/code_intel/related');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/code_intel/related.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
