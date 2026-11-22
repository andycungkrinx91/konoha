'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/handlers/anthropic_format.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/bridge/handlers/anthropic_format');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/handlers/anthropic_format.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
