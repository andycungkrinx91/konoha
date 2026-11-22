'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/embed_diagnostics.ts`.
 */
let compiled;
try {
  compiled = require('../dist/embed_diagnostics');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/embed_diagnostics.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
