'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/config_backup_manager.ts` and
 * compiles to `dist/config_backup_manager.js`.
 */

let compiled;
try {
  compiled = require('../dist/config_backup_manager');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/config_backup_manager.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
