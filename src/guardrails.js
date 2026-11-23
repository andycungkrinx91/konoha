'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/guardrails.ts` and
 * compiles to `dist/guardrails.js`.
 */
let compiled;
try {
  compiled = require('../dist/guardrails');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/guardrails.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
