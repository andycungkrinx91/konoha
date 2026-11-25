'use strict';

/**
 * Compiled-output shim for src/queue/worker.ts.
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../../dist/queue/worker');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/queue/worker.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
