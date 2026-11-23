'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/db_recovery_salvage.ts`
 * and compiles to `dist/db_recovery_salvage.js`.
 */
let compiled;
try {
  compiled = require('../dist/db_recovery_salvage');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/db_recovery_salvage.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
