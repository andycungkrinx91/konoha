'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/nine_router.ts`.
 */
let compiled;
try {
  compiled = require('../dist/nine_router');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/nine_router.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
