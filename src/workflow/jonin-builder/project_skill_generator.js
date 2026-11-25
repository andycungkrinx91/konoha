'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/jonin-builder/project_skill_generator.ts`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/jonin-builder/project_skill_generator');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/jonin-builder/project_skill_generator.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
