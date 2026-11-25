'use strict';

/**
 * Compiled-output shim for src/file_tools_mcp.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/file_tools_mcp');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/file_tools_mcp.js. Run `pnpm build:ts`.');
  }
  throw err;
}
if (require.main === module && typeof compiled.main === 'function') {
  compiled.main();
}
module.exports = compiled;
