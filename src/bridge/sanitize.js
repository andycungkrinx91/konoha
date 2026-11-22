'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/sanitize.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/sanitize');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/sanitize.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
