'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/chunin_research_loop.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/chunin_research_loop');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/chunin_research_loop.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
