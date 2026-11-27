'use strict';
/**
 * Compiled-output shim. Implementation lives in `web/controllers/projects_controller.ts` and
 * compiles to `dist/web/controllers/projects_controller.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/web/controllers/projects_controller');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web/controllers/projects_controller.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
