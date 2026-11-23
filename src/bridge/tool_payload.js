'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/tool_payload.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/tool_payload');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/tool_payload.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
