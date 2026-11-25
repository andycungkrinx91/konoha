'use strict';

/**
 * Compiled-output shim for src/agent_deployer.ts.
 *
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../dist/agent_deployer');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/agent_deployer.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
