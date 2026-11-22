'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/vscode-mock.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/vscode-mock');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/vscode-mock.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
