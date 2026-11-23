'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/workflow/akatsuki/tool_profiles.ts` and compiles to
 * `dist/workflow/akatsuki/tool_profiles.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/workflow/akatsuki/tool_profiles');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/akatsuki/tool_profiles.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
