'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/code_intel/vector_cache.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/code_intel/vector_cache');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/code_intel/vector_cache.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
