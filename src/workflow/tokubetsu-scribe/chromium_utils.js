'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/tokubetsu-scribe/chromium_utils.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/tokubetsu-scribe/chromium_utils');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/tokubetsu-scribe/chromium_utils.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
