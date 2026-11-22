'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/runtime_state.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/runtime_state');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/runtime_state.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
