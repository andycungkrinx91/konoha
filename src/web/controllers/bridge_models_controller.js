'use strict';
/**
 * Compiled-output shim. Implementation lives in `web/controllers/bridge_models_controller.ts` and
 * compiles to `dist/web/controllers/bridge_models_controller.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/web/controllers/bridge_models_controller');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web/controllers/bridge_models_controller.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
