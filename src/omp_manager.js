'use strict';
/**
 * Compiled-output shim. Implementation lives in `omp_manager.ts` and
 * compiles to `dist/omp_manager.js`.
 */
let compiled;
try {
  compiled = require('../dist/omp_manager');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/omp_manager.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
