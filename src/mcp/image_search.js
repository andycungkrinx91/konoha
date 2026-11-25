'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/image_search.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/image_search');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/image_search.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
