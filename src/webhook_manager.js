'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/webhook_manager.ts` and
 * compiles to `dist/webhook_manager.js`.
 */
let compiled;
try {
  compiled = require('../dist/webhook_manager');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/webhook_manager.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
