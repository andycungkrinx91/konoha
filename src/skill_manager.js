'use strict';
/**
 * Compiled-output shim. Implementation lives in `skill_manager.ts` and
 * compiles to `dist/skill_manager.js`.
 */
let compiled;
try {
  compiled = require('../dist/skill_manager');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/skill_manager.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
