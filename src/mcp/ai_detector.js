'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/ai_detector.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/ai_detector');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/ai_detector.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
