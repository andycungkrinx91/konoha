'use strict';
/**
 * Compiled-output shim. Implementation lives in `workflow/yamanaka/video_v4/prompt_to_spec.ts`
 * and compiles to `dist/workflow/yamanaka/video_v4/prompt_to_spec.js`.
 */
let compiled;
try {
  compiled = require('../../../../dist/workflow/yamanaka/video_v4/prompt_to_spec');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/yamanaka/video_v4/prompt_to_spec.js. Run `pnpm build:ts`.');
  }
  throw err;
}
module.exports = compiled;
