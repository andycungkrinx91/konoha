'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/db_bridges.ts` and
 * compiles to `dist/db_bridges.js`.
 */
let compiled;
try {
  compiled = require('../dist/db_bridges');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/db_bridges.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
