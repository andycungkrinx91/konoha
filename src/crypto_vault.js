'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/crypto_vault.ts` and
 * compiles to `dist/crypto_vault.js`.
 */
let compiled;
try {
  compiled = require('../dist/crypto_vault');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/crypto_vault.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
