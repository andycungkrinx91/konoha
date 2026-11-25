'use strict';

/**
 * Compiled-output shim for src/langgraph_checkpointer.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/langgraph_checkpointer');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/langgraph_checkpointer.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
