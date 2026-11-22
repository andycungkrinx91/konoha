'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/prefix_stability.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/prefix_stability');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/prefix_stability.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
