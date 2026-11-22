'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/request_scheduler.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/request_scheduler');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/request_scheduler.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
