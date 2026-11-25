'use strict';

/**
 * Compiled-output shim for src/server.ts.
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
const compiled = require('../dist/server');
if (require.main === module && typeof compiled.runCli === 'function') {
  compiled.runCli();
}
module.exports = compiled;
