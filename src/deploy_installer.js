'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/deploy_installer.ts` and
 * compiles to `dist/deploy_installer.js`.
 */

let compiled;
try {
  compiled = require('../dist/deploy_installer');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/deploy_installer.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
