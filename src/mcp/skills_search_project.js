'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/skills_search_project.ts` and
 * compiles to `dist/mcp/skills_search_project.js`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/skills_search_project');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/skills_search_project.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
