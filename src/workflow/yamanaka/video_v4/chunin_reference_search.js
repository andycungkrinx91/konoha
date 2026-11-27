'use strict';
/**
 * Compiled-output shim. Implementation lives in `workflow/yamanaka/video_v4/chunin_reference_search.ts`
 * and compiles to `dist/workflow/yamanaka/video_v4/chunin_reference_search.js`.
 */
let compiled;
try {
  compiled = require('../../../../dist/workflow/yamanaka/video_v4/chunin_reference_search');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/yamanaka/video_v4/chunin_reference_search.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
