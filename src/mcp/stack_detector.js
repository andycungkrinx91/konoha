'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/stack_detector.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/stack_detector');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/stack_detector.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
