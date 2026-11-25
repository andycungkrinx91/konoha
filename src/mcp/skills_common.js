'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/mcp/skills_common.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/skills_common');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/mcp/skills_common.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
