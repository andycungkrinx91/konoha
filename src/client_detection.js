'use strict';

/**
 * Compiled-output shim for src/client_detection.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/client_detection');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/client_detection.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
