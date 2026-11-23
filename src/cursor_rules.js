'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/cursor_rules.ts`.
 */
let compiled;
try {
  compiled = require('../dist/cursor_rules');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/cursor_rules.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
