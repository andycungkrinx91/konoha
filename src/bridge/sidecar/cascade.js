'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/bridge/sidecar/cascade.ts` and
 * compiles to `dist/bridge/sidecar/cascade.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/bridge/sidecar/cascade');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/sidecar/cascade.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
