'use strict';

/**
 * Compiled-output shim for src/client_model_discovery.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/client_model_discovery');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/client_model_discovery.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
