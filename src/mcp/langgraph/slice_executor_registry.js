'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/langgraph/slice_executor_registry.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/mcp/langgraph/slice_executor_registry');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/langgraph/slice_executor_registry.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
