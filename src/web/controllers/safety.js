'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/web/controllers/safety.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/web/controllers/safety');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web/controllers/safety.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
