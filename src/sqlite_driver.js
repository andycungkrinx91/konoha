'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/sqlite_driver.ts`.
 */
let compiled;
try {
  compiled = require('../dist/sqlite_driver');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/sqlite_driver.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
