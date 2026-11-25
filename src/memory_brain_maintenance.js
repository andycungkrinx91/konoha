'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/memory_brain_maintenance.ts` and
 * compiles to `dist/memory_brain_maintenance.js`.
 */
let compiled;
try {
  compiled = require('../dist/memory_brain_maintenance');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/memory_brain_maintenance.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
