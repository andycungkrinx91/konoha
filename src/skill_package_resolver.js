'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/skill_package_resolver.ts`.
 */
let compiled;
try {
  compiled = require('../dist/skill_package_resolver');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/skill_package_resolver.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
