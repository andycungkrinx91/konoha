'use strict';

/**
 * Compiled-output shim for src/mcp/sannin_keyword_scoring.ts.
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/sannin_keyword_scoring');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/sannin_keyword_scoring.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
