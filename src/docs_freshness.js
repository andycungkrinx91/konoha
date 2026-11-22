'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/docs_freshness.ts`.
 */
let compiled;
try {
  compiled = require('../dist/docs_freshness');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/docs_freshness.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
