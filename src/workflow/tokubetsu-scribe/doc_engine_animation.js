'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/workflow/tokubetsu-scribe/doc_engine_animation.ts` and compiles to
 * `dist/workflow/tokubetsu-scribe/doc_engine_animation.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/tokubetsu-scribe/doc_engine_animation');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/workflow/tokubetsu-scribe/doc_engine_animation.js. ' +
        'Run `pnpm build:ts`.'
    );
  }
  throw err;
}

module.exports = compiled;
