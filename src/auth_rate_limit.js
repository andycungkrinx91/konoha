'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/auth_rate_limit.ts`.
 */
let compiled;
try {
  compiled = require('../dist/auth_rate_limit');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/auth_rate_limit.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
