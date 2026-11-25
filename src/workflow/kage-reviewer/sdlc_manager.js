'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/kage-reviewer/sdlc_manager.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/kage-reviewer/sdlc_manager');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/kage-reviewer/sdlc_manager.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
