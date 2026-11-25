'use strict';

/**
 * Compiled-output shim for src/agent_storage.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/agent_storage');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/agent_storage.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
