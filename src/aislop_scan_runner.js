'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/aislop_scan_runner.ts`.
 */
let compiled;
try {
  compiled = require('../dist/aislop_scan_runner');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/aislop_scan_runner.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
