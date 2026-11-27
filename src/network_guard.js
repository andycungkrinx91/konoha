'use strict';

/**
 * Compiled-output shim for src/network_guard.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/network_guard');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/network_guard.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
