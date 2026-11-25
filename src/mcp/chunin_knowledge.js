'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/mcp/chunin_knowledge.ts` and
 * compiles to `dist/mcp/chunin_knowledge.js`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/chunin_knowledge');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/chunin_knowledge.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
