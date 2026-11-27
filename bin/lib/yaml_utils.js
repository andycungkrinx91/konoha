'use strict';

/**
 * Compiled-output shim for bin/lib/yaml_utils.ts.
 * Edit the TypeScript source and run `pnpm build:ts`.
 */
let compiled;
try {
  compiled = require('../../dist/bin/lib/yaml_utils');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/bin/lib/yaml_utils.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
