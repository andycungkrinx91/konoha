'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/prompt_hook.ts`.
 */
let compiled;
try {
  compiled = require('../dist/prompt_hook');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/prompt_hook.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
