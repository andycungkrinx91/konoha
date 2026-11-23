'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/genin_guard.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/genin_guard');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/genin_guard.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
