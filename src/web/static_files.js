'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/web/static_files.ts` and
 * compiles to `dist/web/static_files.js`.
 */
let compiled;
try {
  compiled = require('../../dist/web/static_files');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web/static_files.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
