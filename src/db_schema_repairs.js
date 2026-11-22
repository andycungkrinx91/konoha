'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/db_schema_repairs.ts`.
 */
let compiled;
try {
  compiled = require('../dist/db_schema_repairs');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/db_schema_repairs.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
