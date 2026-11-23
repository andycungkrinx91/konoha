'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/workflow/kage-reviewer/docs_ai_extractors.ts` and compiles to
 * `dist/workflow/kage-reviewer/docs_ai_extractors.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/kage-reviewer/docs_ai_extractors');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/workflow/kage-reviewer/docs_ai_extractors.js. ' +
        'Run `pnpm build:ts`.'
    );
  }
  throw err;
}

module.exports = compiled;
