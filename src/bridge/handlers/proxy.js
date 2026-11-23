'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/handlers/proxy.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/bridge/handlers/proxy');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/handlers/proxy.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
