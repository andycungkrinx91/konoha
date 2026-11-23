'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/stream_usage.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/stream_usage');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/stream_usage.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
