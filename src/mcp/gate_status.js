'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/gate_status.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/gate_status');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/gate_status.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
