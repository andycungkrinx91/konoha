'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/auth.ts` and
 * compiles to `dist/auth.js`.
 */
let compiled;
try {
  compiled = require('../dist/auth');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/auth.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
