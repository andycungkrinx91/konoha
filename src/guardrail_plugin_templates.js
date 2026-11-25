'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/guardrail_plugin_templates.ts` and
 * compiles to `dist/guardrail_plugin_templates.js`.
 */
let compiled;
try {
  compiled = require('../dist/guardrail_plugin_templates');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/guardrail_plugin_templates.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
