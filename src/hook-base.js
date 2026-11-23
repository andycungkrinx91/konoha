'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/hook-base.ts` and
 * compiles to `dist/hook-base.js`.
 */
let compiled;
try {
  compiled = require('../dist/hook-base');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/hook-base.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
