'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/vector_extension.ts`.
 */
let compiled;
try {
  compiled = require('../dist/vector_extension');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/vector_extension.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
