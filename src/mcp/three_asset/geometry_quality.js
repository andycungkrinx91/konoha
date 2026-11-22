'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/three_asset/geometry_quality.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/mcp/three_asset/geometry_quality');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/three_asset/geometry_quality.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
