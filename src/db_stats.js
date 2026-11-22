'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/db_stats.ts`.
 */
let compiled;
try {
  compiled = require('../dist/db_stats');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/db_stats.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
