'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/client_commands.ts`.
 */
let compiled;
try {
  compiled = require('../dist/client_commands');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/client_commands.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
