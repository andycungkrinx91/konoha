'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/cache_capability.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/cache_capability');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/cache_capability.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
