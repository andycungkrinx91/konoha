'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/bridge/handlers/debug.ts` and
 * compiles to `dist/bridge/handlers/debug.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/bridge/handlers/debug');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/handlers/debug.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
