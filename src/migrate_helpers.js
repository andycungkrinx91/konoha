'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/migrate_helpers.ts` and
 * compiles to `dist/migrate_helpers.js`.
 */
let compiled;
try {
  compiled = require('../dist/migrate_helpers');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/migrate_helpers.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
