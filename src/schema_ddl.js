'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/schema_ddl.ts`.
 */
let compiled;
try {
  compiled = require('../dist/schema_ddl');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/schema_ddl.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
