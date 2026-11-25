'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/todo_walkthrough_sync.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/todo_walkthrough_sync');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/todo_walkthrough_sync.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
