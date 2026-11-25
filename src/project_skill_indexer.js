'use strict';

/**
 * Compiled-output shim for src/project_skill_indexer.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/project_skill_indexer');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/project_skill_indexer.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
