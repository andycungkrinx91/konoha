'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/token_sampler.ts` and
 * compiles to `dist/token_sampler.js`.
 */
let compiled;
try {
  compiled = require('../dist/token_sampler');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/token_sampler.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
