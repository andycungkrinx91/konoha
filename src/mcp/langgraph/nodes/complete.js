'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/langgraph/nodes/complete.ts`.
 */
let compiled;
try {
  compiled = require('../../../../dist/mcp/langgraph/nodes/complete');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/langgraph/nodes/complete.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
