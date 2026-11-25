'use strict';

/**
 * Compiled-output shim for src/semantic_status.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/semantic_status');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/semantic_status.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
