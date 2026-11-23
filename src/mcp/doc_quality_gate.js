'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/mcp/doc_quality_gate.ts` and
 * compiles to `dist/mcp/doc_quality_gate.js`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/doc_quality_gate');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/doc_quality_gate.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
