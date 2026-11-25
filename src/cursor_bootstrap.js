#!/usr/bin/env node
'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/cursor_bootstrap.ts`.
 */
let compiled;
try {
  compiled = require('../dist/cursor_bootstrap');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/cursor_bootstrap.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
