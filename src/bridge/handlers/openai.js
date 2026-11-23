'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/handlers/openai.ts`
 * and compiles to `dist/bridge/handlers/openai.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/bridge/handlers/openai');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/handlers/openai.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
