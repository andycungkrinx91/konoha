'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/mcp/three_asset/part_library.ts` and
 * compiles to `dist/mcp/three_asset/part_library.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/mcp/three_asset/part_library');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/three_asset/part_library.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
