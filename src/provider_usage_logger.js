'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/provider_usage_logger.ts`.
 */
let compiled;
try {
  compiled = require('../dist/provider_usage_logger');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/provider_usage_logger.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
