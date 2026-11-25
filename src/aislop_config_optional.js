'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/aislop_config_optional.ts`.
 */
let compiled;
try {
  compiled = require('../dist/aislop_config_optional');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/aislop_config_optional.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
