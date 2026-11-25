'use strict';
/**
 * Compiled-output shim. Implementation lives in `mcp/langgraph/nodes/dispatch.ts` and
 * compiles to `dist/mcp/langgraph/nodes/dispatch.js`.
 */
let compiled;
try {
  compiled = require('../../../../dist/mcp/langgraph/nodes/dispatch');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/langgraph/nodes/dispatch.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
