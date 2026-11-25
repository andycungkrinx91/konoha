'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/context_compaction.ts` and
 * compiles to `dist/context_compaction.js`.
 */
let compiled;
try {
  compiled = require('../dist/context_compaction');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/context_compaction.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
