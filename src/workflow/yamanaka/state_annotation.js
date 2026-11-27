'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/yamanaka/state_annotation.ts`
 * and compiles to `dist/workflow/yamanaka/state_annotation.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/yamanaka/state_annotation');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/yamanaka/state_annotation.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
