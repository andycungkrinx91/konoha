'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/soul_seeds.ts`.
 */
let compiled;
try {
  compiled = require('../dist/soul_seeds');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/soul_seeds.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
