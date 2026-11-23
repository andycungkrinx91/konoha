'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/yamanaka/arena_combat/schema.ts`.
 */
let compiled;
try {
  compiled = require('../../../../dist/workflow/yamanaka/arena_combat/schema.js');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/yamanaka/arena_combat/schema.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
