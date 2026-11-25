'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/skills_retrieval.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/skills_retrieval');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/skills_retrieval.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
