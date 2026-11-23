'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/code_intel/lsp_framing.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/code_intel/lsp_framing');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/code_intel/lsp_framing.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
