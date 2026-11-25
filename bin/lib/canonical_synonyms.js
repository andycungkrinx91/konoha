'use strict';
/**
 * Compiled-output shim. Implementation lives in `bin/lib/canonical_synonyms.ts` and
 * compiles to `dist/bin/lib/canonical_synonyms.js`.
 */
let compiled;
try {
  compiled = require('../../dist/bin/lib/canonical_synonyms');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bin/lib/canonical_synonyms.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
