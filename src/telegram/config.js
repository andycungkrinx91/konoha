'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/telegram/config.ts` and
 * compiles to `dist/telegram/config.js`.
 */
let compiled;
try {
  compiled = require('../../dist/telegram/config');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/telegram/config.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
