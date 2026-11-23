'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/rtk_installer.ts`.
 */
let compiled;
try {
  compiled = require('../dist/rtk_installer');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/rtk_installer.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
