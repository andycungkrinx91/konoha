'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/token_usage.ts`.
 */
let compiled;
try {
  compiled = require('../dist/token_usage');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/token_usage.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
