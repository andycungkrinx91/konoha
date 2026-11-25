'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/agent_stats.ts` and
 * compiles to `dist/agent_stats.js`.
 */
let compiled;
try {
  compiled = require('../dist/agent_stats');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/agent_stats.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
