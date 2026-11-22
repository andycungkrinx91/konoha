'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/three_asset/scene_csg.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/mcp/three_asset/scene_csg');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/three_asset/scene_csg.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
