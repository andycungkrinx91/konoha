'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/code_intel/ast_inspectors.ts` and
 * compiles to `dist/code_intel/ast_inspectors.js`.
 */
let compiled;
try {
  compiled = require('../../dist/code_intel/ast_inspectors');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/code_intel/ast_inspectors.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
