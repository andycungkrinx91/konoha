'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/pi_blocker_template.ts`
 * and compiles to `dist/pi_blocker_template.js`.
 */
let compiled;
try {
  compiled = require('../dist/pi_blocker_template');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/pi_blocker_template.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
