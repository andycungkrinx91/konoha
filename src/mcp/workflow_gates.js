'use strict';
/**
 * Compiled-output shim. Implementation lives in `mcp/workflow_gates.ts` and
 * compiles to `dist/mcp/workflow_gates.js`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/workflow_gates');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/workflow_gates.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
