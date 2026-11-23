'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/code_intel/parser.ts` and
 * compiles to `dist/code_intel/parser.js`.
 */
let compiled;
try {
  compiled = require('../../dist/code_intel/parser');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/code_intel/parser.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
