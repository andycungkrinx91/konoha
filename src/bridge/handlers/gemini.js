'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/handlers/gemini.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/bridge/handlers/gemini');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/handlers/gemini.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
