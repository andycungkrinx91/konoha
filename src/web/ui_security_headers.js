'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/web/ui_security_headers.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/web/ui_security_headers');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web/ui_security_headers.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
