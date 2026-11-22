'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/three_asset/db_3d_queries.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/mcp/three_asset/db_3d_queries');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/three_asset/db_3d_queries.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
