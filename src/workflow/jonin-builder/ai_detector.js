'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/workflow/jonin-builder/ai_detector.ts` and compiles to
 * `dist/workflow/jonin-builder/ai_detector.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/jonin-builder/ai_detector');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/workflow/jonin-builder/ai_detector.js. ' +
        'Run `pnpm build:ts`.'
    );
  }
  throw err;
}

module.exports = compiled;
