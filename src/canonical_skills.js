'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/canonical_skills.ts`.
 */
let compiled;
try {
  compiled = require('../dist/canonical_skills');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/canonical_skills.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
