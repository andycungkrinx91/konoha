'use strict';

/**
 * Compiled-output shim for src/live_activity_attribution.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/live_activity_attribution');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/live_activity_attribution.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
