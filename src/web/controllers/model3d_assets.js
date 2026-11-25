'use strict';

/**
 * Compiled-output shim for src/web/controllers/model3d_assets.ts.
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/web/controllers/model3d_assets');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web/controllers/model3d_assets.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
