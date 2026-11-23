'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp_orphan_guard.ts`.
 */
let compiled;
try {
  compiled = require('../dist/mcp_orphan_guard');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp_orphan_guard.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
