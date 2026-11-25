'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/mcp/langgraph/token_guard.ts` and
 * compiles to `dist/mcp/langgraph/token_guard.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/mcp/langgraph/token_guard');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/langgraph/token_guard.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
