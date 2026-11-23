'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/mcp/three_asset/image_analysis.ts` and
 * compiles to `dist/mcp/three_asset/image_analysis.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/mcp/three_asset/image_analysis');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/three_asset/image_analysis.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
