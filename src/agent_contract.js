'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/agent_contract.ts` and
 * compiles to `dist/agent_contract.js`.
 */
let compiled;
try {
  compiled = require('../dist/agent_contract');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/agent_contract.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
