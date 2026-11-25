'use strict';

/**
 * Compiled-output shim for src/runtime_state.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/runtime_state');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/runtime_state.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
