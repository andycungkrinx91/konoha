'use strict';

/**
 * Compiled-output shim for src/workflow/kage-reviewer/structured_judgment.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/kage-reviewer/structured_judgment');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/kage-reviewer/structured_judgment.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
