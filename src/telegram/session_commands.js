'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/telegram/session_commands.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/telegram/session_commands');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/telegram/session_commands.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
