'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/db_agents.ts` and
 * compiles to `dist/db_agents.js`.
 */
let compiled;
try {
  compiled = require('../dist/db_agents');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/db_agents.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
