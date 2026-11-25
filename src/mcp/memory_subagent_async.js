'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/memory_subagent_async.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/memory_subagent_async');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/memory_subagent_async.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
