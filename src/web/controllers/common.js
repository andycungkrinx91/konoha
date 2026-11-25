'use strict';
/**
 * Compiled-output shim. Implementation lives in `web/controllers/common.ts` and
 * compiles to `dist/web/controllers/common.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/web/controllers/common');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web/controllers/common.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
