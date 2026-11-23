'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/file_tools/read_file_range.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/file_tools/read_file_range');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/file_tools/read_file_range.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
