'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/embed_threads.ts`.
 */
let compiled;
try {
  compiled = require('../dist/embed_threads');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/embed_threads.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
