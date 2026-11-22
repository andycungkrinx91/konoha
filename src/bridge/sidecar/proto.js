'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/sidecar/proto.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/bridge/sidecar/proto');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/sidecar/proto.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
