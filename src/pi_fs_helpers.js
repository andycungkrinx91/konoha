'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/pi_fs_helpers.ts`.
 */
let compiled;
try {
  compiled = require('../dist/pi_fs_helpers');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/pi_fs_helpers.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
