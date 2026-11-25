'use strict';

/**
 * Compiled-output shim for src/secret_redaction.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/secret_redaction');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/secret_redaction.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
