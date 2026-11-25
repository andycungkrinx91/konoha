'use strict';

/**
 * Compiled-output shim for src/workflow_constants.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/workflow_constants');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow_constants.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
