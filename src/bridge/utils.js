'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/utils.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/utils');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/utils.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
