'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/persona_memory_dispatch.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/persona_memory_dispatch');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/persona_memory_dispatch.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
