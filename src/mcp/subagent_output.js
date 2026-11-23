'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/subagent_output.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/subagent_output');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/subagent_output.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
