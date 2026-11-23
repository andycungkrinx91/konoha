'use strict';

/**
 * Compiled-output shim. Implementation lives in
 * `src/mcp/web_search_engines.ts` and compiles to
 * `dist/mcp/web_search_engines.js`.
 */
let compiled;
try {
  compiled = require('../../dist/mcp/web_search_engines');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error(
      'Compiled TypeScript output is missing: dist/mcp/web_search_engines.js. Run `pnpm build:ts`.'
    );
  }
  throw err;
}

module.exports = compiled;
