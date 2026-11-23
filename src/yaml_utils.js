'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/yaml_utils.ts`.
 */
let compiled;
try {
  compiled = require('../dist/yaml_utils');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/yaml_utils.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
