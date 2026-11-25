'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/db_recovery.ts` and
 * compiles to `dist/db_recovery.js`.
 */
let compiled;
try {
  compiled = require('../dist/db_recovery');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/db_recovery.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
