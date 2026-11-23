'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/mcp/langgraph/checkpointer.ts` and compiles to
 * `dist/mcp/langgraph/checkpointer.js`.
 */
let compiled;
try {
  compiled = require('../../../dist/mcp/langgraph/checkpointer');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/mcp/langgraph/checkpointer.js. ' +
        'Run `pnpm build:ts`.'
    );
  }
  throw err;
}

module.exports = compiled;
