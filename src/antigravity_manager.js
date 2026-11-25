'use strict';

/**
 * Compiled-output shim for src/antigravity_manager.ts.
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/antigravity_manager');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/antigravity_manager.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
