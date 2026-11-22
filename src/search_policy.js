'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/search_policy.ts`.
 */
let compiled;
try {
  compiled = require('../dist/search_policy');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/search_policy.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
