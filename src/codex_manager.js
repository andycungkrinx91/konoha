'use strict';
/**
 * Compiled-output shim. Implementation lives in `codex_manager.ts` and
 * compiles to `dist/codex_manager.js`.
 */
let compiled;
try {
  compiled = require('../dist/codex_manager');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/codex_manager.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
