'use strict';

/**
 * Compiled-output shim for src/telegram/poller_gates.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../../dist/telegram/poller_gates');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/telegram/poller_gates.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
