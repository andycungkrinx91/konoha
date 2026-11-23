'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/file_tools/find_files_clean.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/file_tools/find_files_clean');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/file_tools/find_files_clean.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
