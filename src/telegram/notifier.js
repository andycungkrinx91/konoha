'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/telegram/notifier.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/telegram/notifier');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/telegram/notifier.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
