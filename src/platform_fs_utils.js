'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/platform_fs_utils.ts`.
 */
let compiled;
try {
  compiled = require('../dist/platform_fs_utils');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/platform_fs_utils.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
