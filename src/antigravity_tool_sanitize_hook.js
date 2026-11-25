#!/usr/bin/env node
'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/antigravity_tool_sanitize_hook.ts`.
 */
let compiled;
try {
  compiled = require('../dist/antigravity_tool_sanitize_hook');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/antigravity_tool_sanitize_hook.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
