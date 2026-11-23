'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/workflow_sannin_dispatch.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/workflow_sannin_dispatch');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/workflow_sannin_dispatch.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
