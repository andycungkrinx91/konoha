'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/workflow/chunin-intel/framer_marketplace_rea.ts` and compiles to
 * `dist/workflow/chunin-intel/framer_marketplace_rea.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/chunin-intel/framer_marketplace_rea');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/chunin-intel/framer_marketplace_rea.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
