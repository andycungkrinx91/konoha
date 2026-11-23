'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/yamanaka/video_v3/graph.ts`.
 */
let compiled;
try {
  compiled = require('../../../../dist/workflow/yamanaka/video_v3/graph.js');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/yamanaka/video_v3/graph.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
