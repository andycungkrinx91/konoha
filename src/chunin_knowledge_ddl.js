'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/chunin_knowledge_ddl.ts`.
 */
let compiled;
try {
  compiled = require('../dist/chunin_knowledge_ddl');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/chunin_knowledge_ddl.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
