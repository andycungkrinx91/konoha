'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/code_intel/walker.ts` and
 * compiles to `dist/code_intel/walker.js`.
 */

let compiled;
try {
  compiled = require('../../dist/code_intel/walker');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/code_intel/walker.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
