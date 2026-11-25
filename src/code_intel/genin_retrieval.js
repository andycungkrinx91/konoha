'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/code_intel/genin_retrieval.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/code_intel/genin_retrieval');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/code_intel/genin_retrieval.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
