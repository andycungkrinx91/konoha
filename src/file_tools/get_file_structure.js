'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/file_tools/get_file_structure.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/file_tools/get_file_structure');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/file_tools/get_file_structure.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
