'use strict';
/**
 * Compiled-output shim. Implementation lives in `web/controllers/services_integrations.ts` and
 * compiles to `dist/web/controllers/services_integrations.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/web/controllers/services_integrations');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web/controllers/services_integrations.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
