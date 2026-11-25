'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/langgraph/budget.ts` and
 * compiles to `dist/mcp/langgraph/budget.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/mcp/langgraph/budget');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/langgraph/budget.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
