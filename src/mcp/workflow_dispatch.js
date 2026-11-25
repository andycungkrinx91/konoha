'use strict';

/**
 * Compiled-output shim for src/mcp/workflow_dispatch.ts.
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/workflow_dispatch');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/workflow_dispatch.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
