'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/uvx_runtime.ts`.
 */
let compiled;
try {
  compiled = require('../dist/uvx_runtime');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/uvx_runtime.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
