'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/langgraph/nodes/error.ts`.
 */
let compiled;
try {
  compiled = require('../../../../dist/mcp/langgraph/nodes/error');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/langgraph/nodes/error.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
