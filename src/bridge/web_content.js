'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/bridge/web_content.ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bridge/web_content');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bridge/web_content.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
