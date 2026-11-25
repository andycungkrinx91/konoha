'use strict';

/**
 * Compiled-output shim for src/image_search.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/image_search');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/image_search.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
