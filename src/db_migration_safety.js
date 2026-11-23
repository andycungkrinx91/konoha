'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/db_migration_safety.ts`.
 */
let compiled;
try {
  compiled = require('../dist/db_migration_safety');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/db_migration_safety.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
