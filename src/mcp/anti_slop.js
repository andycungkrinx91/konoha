'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/anti_slop.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/anti_slop');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/anti_slop.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
