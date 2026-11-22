'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/embed_batching.ts`.
 */
let compiled;
try {
  compiled = require('../dist/embed_batching');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/embed_batching.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
