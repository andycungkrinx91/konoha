'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/code_intel/chunker.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/code_intel/chunker');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/code_intel/chunker.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
