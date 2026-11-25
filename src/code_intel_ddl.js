'use strict';

/**
 * Compiled-output shim for src/code_intel_ddl.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/code_intel_ddl');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/code_intel_ddl.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
