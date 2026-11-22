'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/hf_cache_resolver.ts`.
 */
let compiled;
try {
  compiled = require('../dist/hf_cache_resolver');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/hf_cache_resolver.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
