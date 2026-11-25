'use strict';

/**
 * Compiled-output shim for src/pi_workflow_mandate.ts.
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/pi_workflow_mandate');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/pi_workflow_mandate.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
