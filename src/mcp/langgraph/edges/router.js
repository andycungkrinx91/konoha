'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/langgraph/edges/router.ts`.
 */
let compiled;
try {
  compiled = require('../../../../dist/mcp/langgraph/edges/router');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/langgraph/edges/router.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
