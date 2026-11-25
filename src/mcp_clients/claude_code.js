'use strict';
/**
 * Compiled-output shim. Implementation lives in `mcp_clients/claude_code.ts` and
 * compiles to `dist/mcp_clients/claude_code.js`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp_clients/claude_code');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp_clients/claude_code.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
