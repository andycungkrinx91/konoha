'use strict';

/**
 * Compiled-output shim. Implementation lives in `src/workflow/yamanaka/video_v4/story_schema.ts`.
 */
let compiled;
try {
  compiled = require('../../../../dist/workflow/yamanaka/video_v4/story_schema.js');
} catch (err) {
  if (err && err.code === 'MODULE_NOT_FOUND') {
    throw new Error('Compiled TypeScript output is missing: dist/workflow/yamanaka/video_v4/story_schema.js. Run `pnpm build:ts`.');
  }
  throw err;
}

module.exports = compiled;
