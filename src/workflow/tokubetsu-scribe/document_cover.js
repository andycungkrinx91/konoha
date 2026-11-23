'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/workflow/tokubetsu-scribe/document_cover.ts` and compiles to
 * `dist/workflow/tokubetsu-scribe/document_cover.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/tokubetsu-scribe/document_cover');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/workflow/tokubetsu-scribe/document_cover.js. ' +
        'Run `pnpm build:ts`.'
    );
  }
  throw err;
}

module.exports = compiled;
