'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/code_intel/store.ts` and
 * compiles to `dist/code_intel/store.js`.
 */
let compiled;
try {
  compiled = require('../../dist/code_intel/store');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/code_intel/store.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
