'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/sidecar/discovery.ts`
 * and compiles to `dist/bridge/sidecar/discovery.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/bridge/sidecar/discovery');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/sidecar/discovery.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
