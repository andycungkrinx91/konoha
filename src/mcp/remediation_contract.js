'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/remediation_contract.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/remediation_contract');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/remediation_contract.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
