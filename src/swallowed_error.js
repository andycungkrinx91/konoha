'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/swallowed_error.ts`.
 */
let compiled;
try {
  compiled = require('../dist/swallowed_error');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/swallowed_error.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
