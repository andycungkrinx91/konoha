'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/build_spec.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/build_spec');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/build_spec.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
