'use strict';
/**
 * Compiled-output shim. Implementation lives in `mcp/langgraph/nodes/execute.ts` and
 * compiles to `dist/mcp/langgraph/nodes/execute.js`.
 */
let compiled;
try {
  compiled = require('../../../../dist/mcp/langgraph/nodes/execute');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/langgraph/nodes/execute.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
