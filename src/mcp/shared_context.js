'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/shared_context.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/shared_context');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/shared_context.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
