'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/guardrail_hitl.ts` and
 * compiles to `dist/guardrail_hitl.js`.
 */
let compiled;
try {
  compiled = require('../dist/guardrail_hitl');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/guardrail_hitl.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
