'use strict';
/**
 * Compiled-output shim. Implementation lives in `mcp/workflow_runner.ts` and
 * compiles to `dist/mcp/workflow_runner.js`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/workflow_runner');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/workflow_runner.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
