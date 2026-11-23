'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/bridge/request_retry.ts` and compiles to
 * `dist/bridge/request_retry.js`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/request_retry');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/bridge/request_retry.js. Run `pnpm build:ts`.'
    );
  }
  throw err;
}

module.exports = compiled;
