'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/vector_chunker.ts`.
 */
let compiled;
try {
  compiled = require('../dist/vector_chunker');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/vector_chunker.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
