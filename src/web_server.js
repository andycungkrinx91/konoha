'use strict';

/**
 * Compiled-output shim for src/web_server.ts.
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/web_server');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/web_server.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
