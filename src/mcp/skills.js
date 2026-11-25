'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/skills.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/skills');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/skills.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
