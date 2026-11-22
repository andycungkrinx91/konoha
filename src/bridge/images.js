'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/images.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/images');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/images.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
