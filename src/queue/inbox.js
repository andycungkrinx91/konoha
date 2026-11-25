'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/queue/inbox.ts` and
 * compiles to `dist/queue/inbox.js`.
 */
let compiled;
try {
  compiled = require('../../dist/queue/inbox');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/queue/inbox.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
