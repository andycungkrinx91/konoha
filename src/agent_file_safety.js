'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/agent_file_safety.ts`.
 */
let compiled;
try {
  compiled = require('../dist/agent_file_safety');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/agent_file_safety.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
