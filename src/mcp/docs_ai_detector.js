'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/docs_ai_detector.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/docs_ai_detector');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/docs_ai_detector.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
