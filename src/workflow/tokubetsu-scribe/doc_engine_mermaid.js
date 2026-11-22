'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/tokubetsu-scribe/doc_engine_mermaid.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/tokubetsu-scribe/doc_engine_mermaid');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/tokubetsu-scribe/doc_engine_mermaid.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
