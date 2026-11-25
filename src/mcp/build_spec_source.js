'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/build_spec_source.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/build_spec_source');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/build_spec_source.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
