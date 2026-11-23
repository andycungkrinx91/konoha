'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/workflow/tokubetsu-scribe/doc_engine_docx.ts` and compiles to
 * `dist/workflow/tokubetsu-scribe/doc_engine_docx.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/tokubetsu-scribe/doc_engine_docx');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/tokubetsu-scribe/doc_engine_docx.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
