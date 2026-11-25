'use strict';

/**
 * Compiled-output shim for src/telegram/session_manager.ts.
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../../dist/telegram/session_manager');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/telegram/session_manager.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
