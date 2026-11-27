'use strict';

/**
 * Compiled-output shim for src/bridge/gateway_gemini_adapter.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/gateway_gemini_adapter');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/gateway_gemini_adapter.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
