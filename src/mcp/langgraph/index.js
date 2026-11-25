'use strict';
/**
 * Compiled-output shim. Implementation lives in `mcp/langgraph/index.ts` and
 * compiles to `dist/mcp/langgraph/index.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/mcp/langgraph/index');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/langgraph/index.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
