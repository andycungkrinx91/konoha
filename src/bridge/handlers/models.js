'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/handlers/models.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/bridge/handlers/models');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/handlers/models.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
