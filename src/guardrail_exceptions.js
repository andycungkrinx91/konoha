'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/guardrail_exceptions.ts`.
 */
let compiled;
try {
  compiled = require('../dist/guardrail_exceptions');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/guardrail_exceptions.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
