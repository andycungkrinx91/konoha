'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/gateway_router.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/gateway_router');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/gateway_router.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
