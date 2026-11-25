'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/chunin-intel/chunin_knowledge.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/chunin-intel/chunin_knowledge');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/chunin-intel/chunin_knowledge.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
