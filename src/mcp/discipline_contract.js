'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/discipline_contract.ts`
 * and compiles to `dist/mcp/discipline_contract.js`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/discipline_contract');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/discipline_contract.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
