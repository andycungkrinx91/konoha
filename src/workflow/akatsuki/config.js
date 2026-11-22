'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/workflow/akatsuki/config.ts` and compiles to
 * `dist/workflow/akatsuki/config.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/akatsuki/config');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/workflow/akatsuki/config.js. ' +
        'Run `pnpm build:ts`.'
    );
  }
  throw err;
}

module.exports = compiled;
