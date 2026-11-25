'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/client_task_ingest.ts` and
 * compiles to `dist/client_task_ingest.js`.
 */
let compiled;
try {
  compiled = require('../dist/client_task_ingest');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/client_task_ingest.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
