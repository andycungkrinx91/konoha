'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/splash.ts`.
 */
let compiled;
try {
  compiled = require('../dist/splash');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/splash.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
