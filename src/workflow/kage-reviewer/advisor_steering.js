'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/kage-reviewer/advisor_steering.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/kage-reviewer/advisor_steering');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/kage-reviewer/advisor_steering.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
