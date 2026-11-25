'use strict';
/**
 * Compiled-output shim. Implementation lives in `web/controllers/csrf_health.ts` and
 * compiles to `dist/web/controllers/csrf_health.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/web/controllers/csrf_health');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web/controllers/csrf_health.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
