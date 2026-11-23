'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/project_context_prompt.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/project_context_prompt');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/project_context_prompt.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
