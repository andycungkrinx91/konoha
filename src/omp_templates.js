'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/omp_templates.ts`.
 */
let compiled;
try {
  compiled = require('../dist/omp_templates');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/omp_templates.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
