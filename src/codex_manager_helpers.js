'use strict';

/**
 * Compiled-output shim for src/codex_manager_helpers.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/codex_manager_helpers');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/codex_manager_helpers.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
