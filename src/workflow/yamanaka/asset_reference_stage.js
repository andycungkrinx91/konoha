'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/yamanaka/asset_reference_stage.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/yamanaka/asset_reference_stage');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/yamanaka/asset_reference_stage.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
