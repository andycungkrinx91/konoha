'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/aislop_config.ts`.
 */
let compiled;
try {
  compiled = require('../dist/aislop_config');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/aislop_config.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
