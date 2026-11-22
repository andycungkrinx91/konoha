'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/arg_validation.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/arg_validation');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/arg_validation.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
