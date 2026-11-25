'use strict';
/**
 * Compiled-output shim. Implementation lives in `src/project_konoha_mcp_guardrail.ts` and
 * compiles to `dist/project_konoha_mcp_guardrail.js`.
 */
let compiled;
try {
  compiled = require('../dist/project_konoha_mcp_guardrail');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/project_konoha_mcp_guardrail.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
