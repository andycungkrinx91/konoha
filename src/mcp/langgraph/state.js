'use strict';
/**
 * Compiled-output shim. Implementation lives in `mcp/langgraph/state.ts` and
 * compiles to `dist/mcp/langgraph/state.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/mcp/langgraph/state');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/langgraph/state.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
