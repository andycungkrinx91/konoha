'use strict';

/**
 * Compiled-output shim for src/web/controllers/yamanaka_studio_helpers.ts.
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/web/controllers/yamanaka_studio_helpers');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web/controllers/yamanaka_studio_helpers.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
