'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/web/controllers/model3d_image_intake.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/web/controllers/model3d_image_intake');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web/controllers/model3d_image_intake.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
