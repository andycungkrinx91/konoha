'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/gpu_telemetry.ts`.
 */
let compiled;
try {
  compiled = require('../dist/gpu_telemetry');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/gpu_telemetry.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
