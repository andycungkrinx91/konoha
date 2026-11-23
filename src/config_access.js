'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/config_access.ts`.
 */
let compiled;
try {
  compiled = require('../dist/config_access');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/config_access.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
