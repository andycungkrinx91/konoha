'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/worktree_isolation.ts` and
 * compiles to `dist/mcp/worktree_isolation.js`.
 */

let compiled;
try {
  compiled = require('../../dist/mcp/worktree_isolation');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/worktree_isolation.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
