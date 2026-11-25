'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/build_spec_common.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/build_spec_common');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/build_spec_common.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
